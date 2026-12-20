const github = 'https://github.com/';

export function nativeMarketRepositoryUrl(source: string) {
  const slug = source.startsWith(github) ? source.slice(github.length) : source;
  if (!/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(slug)) return undefined;
  const name = slug.split('/')[1];
  return name === '.' || name === '..' ? undefined : github + slug;
}

export function isNativeMarketRepositoryUrl(url: string) {
  return url.startsWith(github) && nativeMarketRepositoryUrl(url) === url;
}
