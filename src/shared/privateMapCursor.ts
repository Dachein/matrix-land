const encoder = new TextEncoder();
export const opaqueMapCursor = /^[A-Za-z0-9_-]{40,1000}$/;
export const mapCoordinate = /^[A-Za-z0-9][A-Za-z0-9_-]{0,179}$/;

export function privateMapCursor(secret: string, domain: string, identity: readonly [string, string], purpose: string) {
  const additionalData = encoder.encode(JSON.stringify(['data-map-v1', ...identity, purpose]));
  const key = async () => crypto.subtle.importKey('raw',
    await crypto.subtle.digest('SHA-256', encoder.encode(`${domain}:${secret}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);

  return {
    async encode(after: string, now = Date.now()) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = encoder.encode(JSON.stringify({after, expires: now + 15 * 60 * 1000}));
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData}, await key(), plain));
      const bytes = new Uint8Array(iv.length + encrypted.length);
      bytes.set(iv);
      bytes.set(encrypted, iv.length);
      return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    },
    async decode(value: string, now = Date.now()) {
      if (!opaqueMapCursor.test(value)) throw new Error('data_map_cursor_invalid');
      const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData}, await key(), bytes.slice(12));
      const decoded = JSON.parse(new TextDecoder().decode(plain));
      if (typeof decoded.after !== 'string' || !mapCoordinate.test(decoded.after) || !Number.isFinite(decoded.expires) || decoded.expires <= now) {
        throw new Error('data_map_cursor_invalid');
      }
      return decoded.after as string;
    }
  };
}
