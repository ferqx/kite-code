---
name: pdf
description: Use this skill whenever the user wants to do anything with PDF files. This includes reading or extracting text/tables from PDFs, combining or merging multiple PDFs into one, splitting PDFs apart, rotating pages, adding watermarks, creating new PDFs, filling PDF forms, encrypting/decrypting PDFs, extracting images, and OCR on scanned PDFs to make them searchable. If the user mentions a .pdf file or asks to produce one, use this skill.
license: Complete terms in LICENSE.txt
---

# PDF Processing Guide

## Overview

To continue editing an earlier delivery from this session, use the document helper in a standalone Shell command: `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" history --input latest` (PowerShell prefix: `& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER`). Page with next if needed. Select the matching fileId by name and time. Ask if ambiguous. Use the same prefix with `checkout --input <fileId>` for ordinary edits. It prefers the latest saved workspace file, including local edits, and falls back to the archive only if missing. Honor an explicitly supplied current file or new upload first. Only for explicit restoration or a specific archived version, use `checkout --input <fileId> --mode archived`. Work on the returned scratch draft, preserve local changes and publish under a new name. For exact restoration publish the unchanged draft. On document_version_conflict or an unverified source, stop and explain that nothing was published. The latest local contents are unknown. Omit stale draft values and ask whether to retry from the latest saved file. Never bypass it by copying, staging or switching to the archive.

For every generation, editing, validation and preview command set the `exec_command` **workdir** field to the literal `$KITE_SCRATCH_DIR` (also on PowerShell). This keeps relative files and shell here-documents in task scratch. Use `$KITE_WORKSPACE_DIR` (PowerShell `$env:KITE_WORKSPACE_DIR`) for original workspace paths and final destinations. Omit workdir for the separate delivery command.

In Kite's managed Shell, use the bundled PDF helper for page text, page rendering, A4 generation, page operations and edits to existing text, checkbox and choice fields. Use the workspace copy path supplied with an attachment. The Python examples below apply when their dependencies are already available.

## Read selected pages

Use `pdf-text` to extract a small page selection. The result reports physical page numbers, labels and `nextPage`. An extraction status of `no_extractable_text` usually calls for visual inspection. Complex tables and multi-column reading order may also need a visual check. For a large text result, use `--out` with a new workspace JSON path and inspect only the relevant excerpts.

Use `pdf-render` for the specific pages you need to see. Give it an existing output directory. It creates a fresh subdirectory and returns absolute PNG paths. Call `view_images` with those paths to send the selected pages, including scanned pages, to the model.

```sh
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-text --input "source.pdf" --pages 1-2
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-render --input "source.pdf" --pages 2 --out .
```

```powershell
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER pdf-text --input 'source.pdf' --pages '1-2'
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER pdf-render --input 'source.pdf' --pages 2 --out .
```

## Kite managed PDF workflow

**Publish once.** After validation, run a separate Shell call without workdir. Use the actual top-level scratch filename and final workspace filename (bare names, no directories). POSIX: `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" publish --input 'filled.pdf' --out 'filled.pdf'`. PowerShell: `& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER publish --input 'filled.pdf' --out 'filled.pdf'`. This saves and delivers the same verified bytes. Do not copy first or stage again. Existing targets are preserved. On failure check the final path before retrying. For an already saved file or an explicitly authorized different destination, use `stage --input` on the durable file only. Report the returned `absolutePath` using `[filename](<markdownTarget>)` verbatim.

For a form, inspect the source fields, write an operation specification, and use a new output path. Reopen the saved field data using the same command before staging it. For other PDF operations, use the generation and staging commands.

```sh
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-fields --input source.pdf
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf --input spec.json --out filled.pdf
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" pdf-fields --input filled.pdf
"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" publish --input filled.pdf --out filled.pdf
```

```powershell
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER pdf-fields --input source.pdf
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER pdf --input spec.json --out filled.pdf
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER pdf-fields --input filled.pdf
& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER publish --input filled.pdf --out filled.pdf
```

For fillable forms, read the managed workflow in [FORMS.md](FORMS.md). Use the exact field names and JSON booleans for checkboxes. A visual check mark alone cannot verify that the field is checked in the saved form. Keep page order for a form-fill edit. If the user requires both reordering and interactive field edits in the same deliverable, report the managed helper's limitation before substituting another deliverable.

Verify the saved PDF before staging it. Use the returned `markdownTarget` verbatim in the file link. For operations outside the bundled helper, see [REFERENCE.md](REFERENCE.md).

## Quick Start

```python
from pypdf import PdfReader, PdfWriter

# Read a PDF
reader = PdfReader("document.pdf")
print(f"Pages: {len(reader.pages)}")

# Extract text
text = ""
for page in reader.pages:
    text += page.extract_text()
```

## Python Libraries

### pypdf - Basic Operations

#### Merge PDFs
```python
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
for pdf_file in ["doc1.pdf", "doc2.pdf", "doc3.pdf"]:
    reader = PdfReader(pdf_file)
    for page in reader.pages:
        writer.add_page(page)

with open("merged.pdf", "wb") as output:
    writer.write(output)
```

#### Split PDF
```python
reader = PdfReader("input.pdf")
for i, page in enumerate(reader.pages):
    writer = PdfWriter()
    writer.add_page(page)
    with open(f"page_{i+1}.pdf", "wb") as output:
        writer.write(output)
```

#### Extract Metadata
```python
reader = PdfReader("document.pdf")
meta = reader.metadata
print(f"Title: {meta.title}")
print(f"Author: {meta.author}")
print(f"Subject: {meta.subject}")
print(f"Creator: {meta.creator}")
```

#### Rotate Pages
```python
reader = PdfReader("input.pdf")
writer = PdfWriter()

page = reader.pages[0]
page.rotate(90)  # Rotate 90 degrees clockwise
writer.add_page(page)

with open("rotated.pdf", "wb") as output:
    writer.write(output)
```

### pdfplumber - Text and Table Extraction

#### Extract Text with Layout
```python
import pdfplumber

with pdfplumber.open("document.pdf") as pdf:
    for page in pdf.pages:
        text = page.extract_text()
        print(text)
```

#### Extract Tables
```python
with pdfplumber.open("document.pdf") as pdf:
    for i, page in enumerate(pdf.pages):
        tables = page.extract_tables()
        for j, table in enumerate(tables):
            print(f"Table {j+1} on page {i+1}:")
            for row in table:
                print(row)
```

#### Advanced Table Extraction
```python
import pandas as pd

with pdfplumber.open("document.pdf") as pdf:
    all_tables = []
    for page in pdf.pages:
        tables = page.extract_tables()
        for table in tables:
            if table:  # Check if table is not empty
                df = pd.DataFrame(table[1:], columns=table[0])
                all_tables.append(df)

# Combine all tables
if all_tables:
    combined_df = pd.concat(all_tables, ignore_index=True)
    combined_df.to_excel("extracted_tables.xlsx", index=False)
```

### reportlab - Create PDFs

#### Basic PDF Creation
```python
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

c = canvas.Canvas("hello.pdf", pagesize=letter)
width, height = letter

# Add text
c.drawString(100, height - 100, "Hello World!")
c.drawString(100, height - 120, "This is a PDF created with reportlab")

# Add a line
c.line(100, height - 140, 400, height - 140)

# Save
c.save()
```

#### Create PDF with Multiple Pages
```python
from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.lib.styles import getSampleStyleSheet

doc = SimpleDocTemplate("report.pdf", pagesize=letter)
styles = getSampleStyleSheet()
story = []

# Add content
title = Paragraph("Report Title", styles['Title'])
story.append(title)
story.append(Spacer(1, 12))

body = Paragraph("This is the body of the report. " * 20, styles['Normal'])
story.append(body)
story.append(PageBreak())

# Page 2
story.append(Paragraph("Page 2", styles['Heading1']))
story.append(Paragraph("Content for page 2", styles['Normal']))

# Build PDF
doc.build(story)
```

#### Subscripts and Superscripts

**IMPORTANT**: Never use Unicode subscript/superscript characters (₀₁₂₃₄₅₆₇₈₉, ⁰¹²³⁴⁵⁶⁷⁸⁹) in ReportLab PDFs. The built-in fonts do not include these glyphs, causing them to render as solid black boxes.

Instead, use ReportLab's XML markup tags in Paragraph objects:
```python
from reportlab.platypus import Paragraph
from reportlab.lib.styles import getSampleStyleSheet

styles = getSampleStyleSheet()

# Subscripts: use <sub> tag
chemical = Paragraph("H<sub>2</sub>O", styles['Normal'])

# Superscripts: use <super> tag
squared = Paragraph("x<super>2</super> + y<super>2</super>", styles['Normal'])
```

For canvas-drawn text (not Paragraph objects), manually adjust font the size and position rather than using Unicode subscripts/superscripts.

## Command-Line Tools

### pdftotext (poppler-utils)
```bash
# Extract text
pdftotext input.pdf output.txt

# Extract text preserving layout
pdftotext -layout input.pdf output.txt

# Extract specific pages
pdftotext -f 1 -l 5 input.pdf output.txt  # Pages 1-5
```

### qpdf
```bash
# Merge PDFs
qpdf --empty --pages file1.pdf file2.pdf -- merged.pdf

# Split pages
qpdf input.pdf --pages . 1-5 -- pages1-5.pdf
qpdf input.pdf --pages . 6-10 -- pages6-10.pdf

# Rotate pages
qpdf input.pdf output.pdf --rotate=+90:1  # Rotate page 1 by 90 degrees

# Remove password
qpdf --password=mypassword --decrypt encrypted.pdf decrypted.pdf
```

### pdftk (if available)
```bash
# Merge
pdftk file1.pdf file2.pdf cat output merged.pdf

# Split
pdftk input.pdf burst

# Rotate
pdftk input.pdf rotate 1east output rotated.pdf
```

## Common Tasks

### Extract Text from Scanned PDFs
```python
# Requires: pip install pytesseract pdf2image
import pytesseract
from pdf2image import convert_from_path

# Convert PDF to images
images = convert_from_path('scanned.pdf')

# OCR each page
text = ""
for i, image in enumerate(images):
    text += f"Page {i+1}:\n"
    text += pytesseract.image_to_string(image)
    text += "\n\n"

print(text)
```

### Add Watermark
```python
from pypdf import PdfReader, PdfWriter

# Create watermark (or load existing)
watermark = PdfReader("watermark.pdf").pages[0]

# Apply to all pages
reader = PdfReader("document.pdf")
writer = PdfWriter()

for page in reader.pages:
    page.merge_page(watermark)
    writer.add_page(page)

with open("watermarked.pdf", "wb") as output:
    writer.write(output)
```

### Extract Images
```bash
# Using pdfimages (poppler-utils)
pdfimages -j input.pdf output_prefix

# This extracts all images as output_prefix-000.jpg, output_prefix-001.jpg, etc.
```

### Password Protection
```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
writer = PdfWriter()

for page in reader.pages:
    writer.add_page(page)

# Add password
writer.encrypt("userpassword", "ownerpassword")

with open("encrypted.pdf", "wb") as output:
    writer.write(output)
```

## Quick Reference

| Task | Best Tool | Command/Code |
|------|-----------|--------------|
| Merge PDFs | pypdf | `writer.add_page(page)` |
| Split PDFs | pypdf | One page per file |
| Extract text | pdfplumber | `page.extract_text()` |
| Extract tables | pdfplumber | `page.extract_tables()` |
| Create PDFs | reportlab | Canvas or Platypus |
| Command line merge | qpdf | `qpdf --empty --pages ...` |
| OCR scanned PDFs | pytesseract | Convert to image first |
| Fill PDF forms | pdf-lib or pypdf (see FORMS.md) | See FORMS.md |

## Next Steps

- For advanced pypdfium2 usage, see REFERENCE.md
- For JavaScript libraries (pdf-lib), see REFERENCE.md
- If you need to fill out a PDF form, follow the instructions in FORMS.md
- For troubleshooting guides, see REFERENCE.md
