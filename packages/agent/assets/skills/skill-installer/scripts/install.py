"""Copy selected, reviewed skills without executing or regenerating their contents."""
from contextlib import contextmanager
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

LIMIT = 64 * 1024 * 1024
MAX_FILES = 4096
MAX_FILE = 8 * 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def clean(path):
    parts = path.split("/")
    for part in parts:
        require(part and part == part.rstrip(" .") and part.casefold() != ".git"
                and not re.search(r'[\\:*?"<>|\x00-\x1f]', part)
                and not re.fullmatch(r"(?i:con|prn|aux|nul|com[0-9]|lpt[0-9])", part.split(".")[0]),
                "unsafe path: " + path)
    return path


def plain(path):
    info = path.lstat()
    require(not stat.S_ISLNK(info.st_mode) and not (getattr(info, "st_file_attributes", 0) & 1024),
            "linked path: " + str(path))
    return info


def check_parents(path):
    for parent in reversed(path.parents):
        require(stat.S_ISDIR(plain(parent).st_mode), "unsafe parent")


def read_tree(root):
    check_parents(root)
    files = {}
    total = 0
    count = 0

    def visit(path):
        nonlocal total, count
        info = plain(path)
        count += 1
        require(count <= MAX_FILES, "too many entries")
        if stat.S_ISDIR(info.st_mode):
            for child in path.iterdir():
                if child.name != ".git":
                    visit(child)
            return
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "unsafe file")
        total += info.st_size
        require(info.st_size <= MAX_FILE and total <= LIMIT, "source too large")
        name = clean(path.relative_to(root).as_posix())
        with path.open("rb") as stream:
            require(os.path.samestat(info, os.fstat(stream.fileno())), "source changed")
            data = stream.read(info.st_size + 1)
        require(len(data) == info.st_size, "source changed")
        files[name] = (data, bool(info.st_mode & 0o111))

    visit(root)
    return files


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("unexpected redirect")


def archive(data, commit=None):
    files, seen = {}, set()
    size = 0

    def add(name, length, executable, reader):
        nonlocal size
        name = clean(name)
        require(name.casefold() not in seen, "duplicate entry")
        seen.add(name.casefold())
        size += length
        require(0 <= length <= MAX_FILE and size <= LIMIT, "archive too large")
        content = reader()
        require(len(content) == length, "incomplete entry")
        files[name] = (content, executable)

    if zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if commit:
                require(z.comment == commit.encode("ascii"), "commit mismatch")
            require(len(z.infolist()) <= MAX_FILES, "too many entries")
            for item in z.infolist():
                mode = item.external_attr >> 16
                require(stat.S_IFMT(mode) in (0, stat.S_IFREG, stat.S_IFDIR)
                        and not item.flag_bits & 1, "unsafe ZIP entry")
                clean(item.orig_filename.removesuffix("/"))
                if not item.is_dir():
                    add(item.filename, item.file_size, bool(mode & 0o111), lambda: z.read(item))
    else:
        require(not commit, "expected GitHub ZIP")
        if data.startswith(b"\x1f\x8b"):
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
                data = stream.read(LIMIT + 1)
            require(len(data) <= LIMIT, "archive too large")
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
            for index, item in enumerate(tar):
                require(index < MAX_FILES and (item.isdir() or item.isfile()) and not item.sparse,
                        "unsafe tar entry")
                if item.isdir() and item.name == ".":
                    continue
                name = clean(item.name.removeprefix("./").removesuffix("/"))
                if item.isfile():
                    add(name, item.size, bool(item.mode & 0o111), lambda: tar.extractfile(item).read())
    if commit:
        require(len({name.split("/")[0] for name in files}) == 1, "unexpected archive root")
        return {name.split("/", 1)[1]: value for name, value in files.items()}
    return files


def source(request):
    if "repo" in request:
        repo, commit = request["repo"], request["commit"]
        require("local" not in request and re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII)
                and repo.split("/")[1] not in (".", "..")
                and re.fullmatch("[0-9a-f]{40}", commit), "expected owner/repo and pinned commit")
        url = f"https://codeload.github.com/{repo}/zip/{commit}"
        with urllib.request.build_opener(NoRedirect).open(url, timeout=45) as response:
            data = response.read(LIMIT + 1)
        require(len(data) <= LIMIT, "download too large")
        return archive(data, commit)
    path = Path(request["local"]).absolute()
    check_parents(path)
    info = plain(path)
    if stat.S_ISDIR(info.st_mode):
        return read_tree(path)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= LIMIT, "unsafe input")
    with path.open("rb") as stream:
        require(os.path.samestat(info, os.fstat(stream.fileno())), "source changed")
        data = stream.read(LIMIT + 1)
    require(len(data) == info.st_size, "source changed")
    if path.name == "SKILL.md":
        return {"SKILL.md": (data, False)}
    return archive(data)


def digest(files):
    manifest = [(name, hashlib.sha256(data).hexdigest()) for name, (data, _) in sorted(files.items())]
    return hashlib.sha256(json.dumps(manifest).encode()).hexdigest()


@contextmanager
def staging_directory(base):
    temp = Path(tempfile.gettempdir()).resolve(strict=True)
    require(temp != Path.cwd() and not temp.is_relative_to((base / ".kite-code" / "skills").resolve()),
            "unsafe temporary directory")
    # Inherit the Windows temp ACL, including the restricted Shell token.
    stage = temp / ("kite-skill-installer-" + secrets.token_hex(16))
    stage.mkdir(mode=0o777 if os.name == "nt" else 0o700)
    owner = plain(stage)
    try:
        yield stage
    finally:
        check_parents(stage)
        require(os.path.samestat(owner, plain(stage)), "temporary directory changed")
        shutil.rmtree(stage)


def write_new(root, owner, rel, content):
    data, executable = content
    target = root / rel
    check_parents(root)
    require(os.path.samestat(owner, plain(root)), "directory changed")
    parent = root
    for part in rel.split("/")[:-1]:
        parent /= part
        parent.mkdir(exist_ok=True)
        require(stat.S_ISDIR(plain(parent).st_mode), "unsafe resource directory")
    with target.open("xb") as stream:
        stream.write(data)
    if executable and os.name != "nt":
        target.chmod(0o755)


def install(base, name, files):
    expected = digest(files)
    with staging_directory(base) as stage:
        owner = plain(stage)
        for rel, content in files.items():
            write_new(stage, owner, rel, content)
        verified = read_tree(stage)
        require(digest(verified) == expected, "staging mismatch")

    for folder in (base / ".kite-code", base / ".kite-code" / "skills"):
        check_parents(folder)
        folder.mkdir(exist_ok=True)
        require(stat.S_ISDIR(plain(folder).st_mode), "unsafe destination")
    dest = folder / name
    original = plain(folder)
    try:
        dest.mkdir()
    except FileExistsError:
        status = "unchanged"
    else:
        # The temporary volume may differ. Reserve the name and write the
        # discovery entry only after every other file has been read back.
        owner = plain(dest)
        try:
            entry = verified.pop("SKILL.md")
            for rel, content in verified.items():
                write_new(dest, owner, rel, content)
            require(digest(read_tree(dest)) == digest(verified), "resource mismatch")
            require(os.path.samestat(original, plain(folder)), "destination changed")
            write_new(dest, owner, "SKILL.md", entry)
        except (OSError, ValueError) as error:
            raise ValueError(f"{error}; check incomplete destination at {dest}") from error
        status = "installed"
    require(os.path.samestat(original, plain(folder)), "destination changed")
    require(digest(read_tree(dest)) == expected, "destination conflict or readback mismatch")
    return dict(name=name, status=status, path=str(dest), files=len(files), sha256=expected)


def process(request):
    paths = request["paths"]
    require(isinstance(paths, list) and 0 < len(paths) <= 128, "select explicit paths")
    files = source(request)
    plan = {}
    for path in paths:
        prefix = "" if path == "." else clean(path) + "/"
        selected = {key[len(prefix):]: value for key, value in files.items() if key.startswith(prefix)}
        require("SKILL.md" in selected, "missing SKILL.md: " + path)
        body = selected["SKILL.md"][0].decode("utf-8-sig").replace("\r\n", "\n")
        header = re.match(r"---\n(.*?)\n---(?:\n|$)", body, re.S)
        require(header and re.search(r"(?m)^description:[ \t]*\S", header[1]), "missing description")
        match = re.search(r"""(?m)^name:[ \t]*['"]?([a-z0-9][a-z0-9-]{0,63})['"]?[ \t]*$""", header[1])
        require(match and match[1] not in ("browser-use", "computer-use"), "invalid skill name")
        name = clean(match[1])
        require(name not in plan and not name.endswith("-"), "duplicate or invalid name")
        require(not any(key.endswith("/SKILL.md") for key in selected), "select individual skills")
        plan[name] = selected
    scope = request["scope"]
    require(scope in ("personal", "project"), "unknown scope")
    base = Path.cwd() if scope == "project" else Path.home()
    results = []
    for name, selected in plan.items():
        try:
            results.append(install(base, name, selected))
        except (OSError, ValueError, AttributeError) as error:
            results.append(dict(name=name, status="failed", error=str(error)))
    return results


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 1, "expected JSON on stdin")
        results = process(json.loads(sys.stdin.buffer.read(65537).decode("utf-8-sig")))
        print(json.dumps(results))
        sys.exit(int(any(row["status"] == "failed" for row in results)))
    except Exception as error:
        print(json.dumps({"status": "failed", "error": str(error)}))
        sys.exit(1)
