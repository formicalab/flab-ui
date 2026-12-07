// Human-readable names for strongSwan / IANA algorithm identifiers.

// strongSwan DH/KE transform names -> IANA group numbers (RFC 3526 MODP, RFC 5903/8031 ECP and Curve*).
const DH_GROUP = {
  MODP_768: 1, MODP_1024: 2, MODP_1536: 5, MODP_2048: 14, MODP_3072: 15, MODP_4096: 16, MODP_6144: 17, MODP_8192: 18,
  ECP_256: 19, ECP_384: 20, ECP_521: 21, ECP_224: 26, CURVE_25519: 31, CURVE_448: 32,
};

// "AES_GCM_16" + 256 -> "AES-256-GCM"; shorter ICVs are appended (AES-256-GCM-96).
export function encName(alg, keysize) {
  if (!alg) return '–';
  let m = alg.match(/^AES_(GCM|CCM)_(\d+)$/);
  if (m) return `AES-${keysize ?? '?'}-${m[1]}${m[2] === '16' ? '' : '-' + m[2] * 8}`;
  m = alg.match(/^AES_(CBC|CTR)$/);
  if (m) return `AES-${keysize ?? '?'}-${m[1]}`;
  if (alg === 'CHACHA20_POLY1305') return 'ChaCha20-Poly1305';
  return alg.replace(/_/g, '-');
}

// True for authenticated-encryption ciphers, which carry their own integrity (no separate integ algorithm).
export const isAead = alg => /GCM|CCM|CHACHA20/.test(alg ?? '');

// Detailed, algorithm-specific description for an encryption transform.
export function encDetail(alg, keysize) {
  if (!alg) return '';
  const bits = keysize ? `${keysize}-bit key` : 'default key size';
  let m = alg.match(/^AES_(GCM|CCM)_(\d+)$/);
  if (m) {
    const icv = Number(m[2]) * 8;
    const mode = m[1] === 'GCM' ? 'Galois/Counter Mode' : 'Counter with CBC-MAC';
    return `AEAD (${mode}) · ${bits} · ${icv}-bit ICV (authenticates & encrypts in one pass)`;
  }
  m = alg.match(/^AES_(CBC|CTR)$/);
  if (m) {
    const mode = m[1] === 'CBC' ? 'Cipher Block Chaining' : 'Counter Mode';
    return `${mode} · ${bits} · requires separate integrity algorithm`;
  }
  if (alg === 'CHACHA20_POLY1305') return 'AEAD stream cipher · 256-bit key · 128-bit Poly1305 ICV (constant-time in software)';
  if (/3DES|DES/.test(alg)) return 'Legacy 64-bit block cipher — weak, avoid';
  return `${alg.replace(/_/g, '-')} · ${bits}`;
}

// "PRF_HMAC_SHA2_384" -> "HMAC-SHA-384"; also used for integrity names such as "HMAC_SHA2_256_128".
export function hashName(name) {
  if (!name) return '–';
  const m = name.replace(/^PRF_/, '').match(/^HMAC_SHA(\d)_(\d+)(?:_(\d+))?$/);
  if (m) return `HMAC-SHA-${m[2]}${m[3] ? '-' + m[3] : ''}`;
  return name.replace(/^PRF_/, '').replace(/_/g, '-');
}

// Detailed, algorithm-specific description for a PRF or integrity transform.
export function hashDetail(name, role = 'prf') {
  if (!name) return '';
  const clean = name.replace(/^PRF_/, '');
  const m = clean.match(/^HMAC_SHA(\d)_(\d+)(?:_(\d+))?$/);
  if (m) {
    const fam = m[1] === '1' ? 'Legacy SHA-1 (weak)' : `SHA-${m[1]} family`;
    const digest = `${m[2]}-bit digest`;
    const icv = m[3] ? ` · ${m[3]}-bit ICV` : '';
    const purpose = role === 'integ' ? 'packet authentication' : 'key derivation';
    return `${fam} · ${digest}${icv} · ${purpose}`;
  }
  if (/AES.*XCBC/i.test(clean)) return `AES-XCBC MAC · ${role === 'integ' ? '96-bit ICV' : 'key derivation'}`;
  if (/MD5/i.test(clean)) return 'Legacy MD5 — cryptographically broken';
  return clean.replace(/_/g, '-');
}

// "ECP_384" -> "ECP-384 · group 20".
export function keName(name) {
  if (!name) return 'none';
  const group = DH_GROUP[name];
  return `${name.replace(/_/g, '-')}${group ? ` · group ${group}` : ''}`;
}

const KE_DETAIL = {
  MODP_768: '768-bit finite-field DH (~64-bit security) — broken, avoid',
  MODP_1024: '1024-bit finite-field DH (~80-bit security) — weak, avoid',
  MODP_1536: '1536-bit finite-field DH (~96-bit security) — legacy',
  MODP_2048: '2048-bit finite-field DH (~112-bit security)',
  MODP_3072: '3072-bit finite-field DH (~128-bit security)',
  MODP_4096: '4096-bit finite-field DH (~150-bit security)',
  MODP_6144: '6144-bit finite-field DH (~175-bit security)',
  MODP_8192: '8192-bit finite-field DH (~192-bit security)',
  ECP_224: 'NIST P-224 elliptic curve (~112-bit security)',
  ECP_256: 'NIST P-256 elliptic curve (~128-bit security)',
  ECP_384: 'NIST P-384 elliptic curve (~192-bit security)',
  ECP_521: 'NIST P-521 elliptic curve (~256-bit security)',
  CURVE_25519: 'X25519 Montgomery curve (~128-bit security)',
  CURVE_448: 'X448 Montgomery curve (~224-bit security)',
};

// Detailed description for a key-exchange / PFS group.
export function keDetail(name) {
  if (!name) return 'No per-tunnel key exchange — Child SA keys derive from Phase 1';
  if (KE_DETAIL[name]) return KE_DETAIL[name];
  if (/ML_KEM|KYBER/i.test(name)) return 'Post-quantum ML-KEM key encapsulation';
  return name.replace(/_/g, '-');
}

// Authentication class reported by strongSwan ("pre-shared key", "public key"...) as a plain label.
export function authName(cls) {
  if (!cls) return '–';
  if (/pre-shared/i.test(cls)) return 'Pre-shared key';
  if (/public key/i.test(cls)) return 'Certificate';
  return cls;
}

// Detailed description for peer authentication method.
export function authDetail(cls) {
  if (!cls) return '';
  if (/pre-shared/i.test(cls)) return 'Symmetric shared secret (key entropy cannot be observed by the router)';
  if (/public key/i.test(cls)) return 'Asymmetric signature (X.509 certificate or raw public key)';
  if (/eap/i.test(cls)) return 'Extensible Authentication Protocol';
  return cls;
}

// Badge kind for a connection's session or SA state (strongSwan state names).
export const stateKind = s => s === 'ESTABLISHED' || s === 'INSTALLED' ? 'success'
  : s === 'DOWN' || s === 'DELETING' ? 'danger' : 'warning';
