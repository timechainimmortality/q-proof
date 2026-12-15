"""Q-Proof Taproot adjunct proposal: public-data BIP341 reference only.
Not a wallet, signer, consensus interpreter or PQ authorization verifier.
"""
import hashlib
import json

P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
     0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)


def H(x):
    return hashlib.sha256(x).digest()


def tagged(tag, data):
    t = H(tag.encode('ascii'))
    return H(t + t + data)


def compact(n):
    if not 0 <= n < 2**64:
        raise ValueError('CompactSize range')
    if n < 253:
        return bytes([n])
    for prefix, size in ((253, 2), (254, 4), (255, 8)):
        if n < 256**size:
            return bytes([prefix]) + n.to_bytes(size, 'little')
    raise ValueError('CompactSize range')


def b32(x):
    if not isinstance(x, bytes) or len(x) != 32:
        raise ValueError('expected 32 bytes')
    return x


def lift(xb):
    x = int.from_bytes(b32(xb), 'big')
    if x >= P:
        raise ValueError('invalid x')
    c = (x*x*x + 7) % P
    y = pow(c, (P+1)//4, P)
    if y*y % P != c:
        raise ValueError('not on curve')
    return x, y if y % 2 == 0 else P-y


def add(a, b):
    if a is None:
        return b
    if b is None:
        return a
    x, y = a
    u, v = b
    if x == u and (y+v) % P == 0:
        return None
    m = ((3*x*x)*pow(2*y, -1, P) if x == u else (v-y)*pow(u-x, -1, P)) % P
    r = (m*m-x-u) % P
    return r, (m*(x-r)-y) % P


def mul_public(k):
    # Only public TapTweak scalars. Variable-time reference arithmetic.
    a, b = None, G
    while k:
        if k & 1:
            a = add(a, b)
        b = add(b, b)
        k >>= 1
    return a


def leaf(script):
    return tagged('TapLeaf', b'\xc0' + compact(len(script)) + script)


def branch(a, b):
    return tagged('TapBranch', b''.join(sorted((b32(a), b32(b)))))


def output(internal, root):
    t = int.from_bytes(tagged('TapTweak', b32(internal)+b32(root)), 'big')
    if t >= N:
        raise ValueError('tweak out of range')
    q = add(lift(internal), mul_public(t))
    if q is None:
        raise ValueError('point at infinity')
    return b'\x51\x20'+q[0].to_bytes(32, 'big'), q[1] & 1


def control(internal, parity, siblings):
    if parity not in (0, 1) or len(siblings) > 128:
        raise ValueError('control block')
    return bytes([0xc0+parity])+b32(internal)+b''.join(map(b32, siblings))


def opening(script, cb, spk):
    if len(cb) < 33 or (len(cb)-33) % 32 or len(cb) > 33+128*32 or cb[0] not in (0xc0, 0xc1):
        return False
    try:
        root = leaf(script)
        for i in range(33, len(cb), 32):
            root = branch(root, cb[i:i+32])
        expected, parity = output(cb[1:33], root)
        return expected == spk and parity == (cb[0] & 1)
    except ValueError:
        return False


def dual(data):
    return H(data) + hashlib.sha3_256(data).digest()


def manifest(salt, network, nonce, internal, base_root, authority, policy):
    # authority is the 48-byte digest portion of the upstream key_id.
    if len(authority) != 48 or len(policy) != 64:
        raise ValueError('authority/policy length')
    return b32(salt)+b'\x01'+b32(network)+b32(nonce)+b32(internal)+b32(base_root)+authority+policy


def adjunct(m):
    if len(m) != 273 or m[32] != 1:
        raise ValueError('manifest format')
    fingerprint = dual(m[:32]+b'QPROOF/TAPROOT-SETUP/v1\n'+m[32:])
    return b'\x6a\x40'+fingerprint


def graft(m):
    script = adjunct(m)
    internal, base_root = m[97:129], m[129:161]
    spk, parity = output(internal, branch(base_root, leaf(script)))
    return script, control(internal, parity, [base_root]), spk


def check_adjunct(m, cb, spk):
    try:
        s = adjunct(m)
        # Enforce the exact top-level graft, not arbitrary inclusion.
        return len(cb) == 65 and cb[1:33] == m[97:129] and cb[33:] == m[129:161] and opening(s, cb, spk)
    except ValueError:
        return False


def witness_delta(d):
    if not 0 <= d <= 127:
        raise ValueError('old depth')
    a, b = 33+32*d, 65+32*d
    return b+len(compact(b))-a-len(compact(a))


def run():
    checks = {}
    def ok(group, test):
        if not test:
            raise AssertionError(group)
        checks[group] = checks.get(group, 0)+1
    B = bytes.fromhex
    # bitcoin/bips bip-0341/wallet-test-vectors.json, scriptPubKey[5], blob
    # 11261b00ba24afb90b62109505d9ca5ddd773b3b. Public vector, no private keys.
    internal = B('e0dfe2300b0dd746a3f8674dfd4525623639042569d829c7f0eed9602d263e6f')
    scripts = list(map(B, [
        '2072ea6adcf1d371dea8fba1035a09f3d24ed5a059799bae114084130ee5898e69ac',
        '202352d137f2f3ab38d1eaa976758873377fa5ebb817372c71e2c542313d4abda8ac',
        '207337c0dd4253cb86f2c43a2351aadd82cccb12a172cd120452b9bb8324f2186aac']))
    a,b,c = map(leaf, scripts)
    bc = branch(b,c)
    paths = [[bc], [c,a], [b,a]]
    base = branch(a,bc)
    ok('BIP341 vector', base.hex() == 'ccbd66c6f7e8fdab47b3a486f59d28262be857f30d4773f2d5ea47f7761ce0e2')
    old_spk, old_parity = output(internal, base)
    ok('BIP341 vector', old_spk.hex() == '512091b64d5324723a985170e4dc5a0f84c041804f2cd12660fa5dec09fc21783605')
    ok('BIP341 vector', old_parity == 0)
    for s,path in zip(scripts, paths):
        ok('BIP341 vector', opening(s,control(internal,old_parity,path),old_spk))
    records = []
    for case in (1,2):
        authority = hashlib.sha384(b'synthetic-key-id'+bytes([case])).digest()
        m = manifest(H(b'fixture-salt'), H(b'synthetic-network'), H(b'contract-nonce'), internal, base, authority, dual(b'synthetic-policy'))
        s,cb,spk = graft(m)
        ok('adjunct', len(s) == 66 and s[:2] == b'\x6a\x40')
        ok('adjunct', len(cb) == 65 and check_adjunct(m,cb,spk))
        ok('adjunct', spk != old_spk and len(spk) == len(old_spk))
        for script,path in zip(scripts,paths):
            old = control(internal,old_parity,path)
            new = control(internal,cb[0]&1,path+[leaf(s)])
            ok('preserve paths', opening(script,new,spk))
            ok('preserve paths', len(new)-len(old) == 32)
            ok('negative', not opening(script,old,spk))
        for pos in (0,32,33,65,97,129,161,209,241):
            bad = bytearray(m); bad[pos] ^= 1
            ok('negative', not check_adjunct(bytes(bad),cb,spk))
        for pos in (0,1,33,64):
            bad = bytearray(cb); bad[pos] ^= 1
            ok('negative', not check_adjunct(m,bytes(bad),spk))
        ok('negative', not check_adjunct(m,cb,old_spk))
        ok('negative', not check_adjunct(m,cb+b'\0'*32,spk))
        ok('negative', not check_adjunct(m[:-1],cb,spk))
        for pos in (2,34):
            bad = bytearray(s); bad[pos] ^= 1
            ok('negative', not opening(bytes(bad),cb,spk))
        records.append({'fixture_id': case, 'manifest_hex': m.hex(), 'adjunct_script_hex': s.hex(), 'control_hex': cb.hex(), 'output_script_hex': spk.hex()})
    ok('negative', records[0]['output_script_hex'] != records[1]['output_script_hex'])
    for d in range(128):
        ok('cost', witness_delta(d) == (34 if d == 6 else 32))
    try:
        witness_delta(128)
    except ValueError:
        ok('cost', True)
    else:
        raise AssertionError('depth limit')
    return {'status':'REFERENCE_PASS', 'checks':sum(checks.values()), 'groups':checks, 'leaf_script_bytes':66, 'adjunct_control_bytes':65, 'funding_script_delta_bytes':0, 'ordinary_scriptpath_delta_wu':32, 'depth_6_delta_wu':34, 'keypath_witness_delta_wu':0, 'synthetic_fixtures':records, 'limitations':['public-data reference only','no Bitcoin Core','no real PQ signature verification','no standing or custody integration','no consensus payout authority']}


if __name__ == '__main__':
    print(json.dumps(run(), indent=2, sort_keys=True))
