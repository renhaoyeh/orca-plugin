const MAX_BYTES = 32 * 1024 * 1024;

export async function downloadHttps(value: string, options: {
  validate: (value: string) => URL;
  service: string;
  httpHint?: string;
  fetcher: typeof fetch;
}): Promise<Buffer> {
  const { validate, service, httpHint = '', fetcher } = options;
  let url = validate(value);
  for (let redirects = 0; redirects < 5; redirects++) {
    const signal = AbortSignal.timeout(20000);
    let response: Response;
    try { response = await fetcher(url.href, { redirect: 'manual', signal }); }
    catch { throw Error(service + ' request failed or timed out.'); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) throw Error(service + ' redirect did not include a destination.');
      url = validate(new URL(location, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`${service} returned HTTP ${response.status}.${httpHint}`);
    }
    if (Number(response.headers.get('content-length')) > MAX_BYTES) {
      await response.body?.cancel();
      throw Error(service + ' response exceeds 32 MiB.');
    }
    if (!response.body) throw Error(service + ' response body is empty.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw Error(service + ' response exceeds 32 MiB.');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error('Too many ' + service + ' redirects.');
}
