// What a request looks like in the log. Typed text, cookies and token-like strings never appear.
const HIDE = new Set(['Input.insertText', 'Input.dispatchKeyEvent', 'Input.imeSetComposition', 'Network.setCookie', 'Network.setCookies',
  'Storage.setCookies', 'Network.setExtraHTTPHeaders', 'Fetch.continueRequest', 'Fetch.fulfillRequest', 'Fetch.continueWithAuth']);

export const redact = s => s
  .replace(/\beyJ[\w-]{8,}(\.[\w-]*)*/g, '[token]')
  .replace(/\b(sk|pk|rk|re|sbp|ghp|gho|glpat|xox[a-z])[-_][\w-]{12,}/g, '[key]')
  .replace(/(bearer\s+)[\w.~+/=-]{8,}/gi, '$1[token]')
  .replace(/((?:password|passwd|secret|token|api_?key|authorization)["'\]]*\s*[:=]\s*)(["'`])(?:(?!\2).)+(\2|$)/gi, '$1$2[hidden]$2');

export function describe(method, params, max = 300) {
  if (HIDE.has(method)) {
    const n = (params?.text || '').length;
    return method === 'Input.insertText' ? `${n} characters (hidden)` : '(hidden)';
  }
  const text = method === 'Runtime.evaluate' ? String(params?.expression ?? '') : JSON.stringify(params ?? {});
  // Cut generously before redacting (a paste can be 7 MB), then to length after, so a cut never exposes half a secret.
  const s = redact(text.slice(0, max * 10).replace(/\s+/g, ' ').trim());
  return s === '{}' ? '' : s.length > max ? s.slice(0, max) + '…' : s;
}
