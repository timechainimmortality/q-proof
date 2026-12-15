"""Standalone SLH-DSA funding evidence experiment for a Taproot adjunct.
Only synthetic inputs, using OpenSSL 3.5; no wallet, chain or standing engine.
"""
import hashlib
import json
import pathlib
import re
import subprocess
import tempfile
from taproot_adjunct import H, dual, manifest, graft, check_adjunct

CONTEXT = 'QPROOF/TAPROOT-FUNDING/v1'
DER_PREFIX = bytes.fromhex('3030300b0609608648016503040315032100')
FIELDS = {'format', 'network', 'setup_fingerprint', 'txid', 'vout', 'value_sats', 'script_pubkey', 'shadow_key_id'}


def canonical(statement):
    # This bounded ASCII-only schema is a subset of upstream canonical JSON.
    return json.dumps(statement, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')


def hex_field(s, n):
    return type(s) is str and re.fullmatch('[0-9a-f]{'+str(n)+'}', s) is not None


def key_id(der):
    if type(der) is not bytes or len(der) != 50 or not der.startswith(DER_PREFIX):
        raise ValueError('not SLH-DSA-SHA2-128f SPKI')
    return 'key_'+hashlib.sha384(der).hexdigest()


def setup_id(setup):
    if type(setup) is not bytes or len(setup) != 273 or setup[32] != 1:
        raise ValueError('setup format')
    return dual(setup[:32]+b'QPROOF/TAPROOT-SETUP/v1\n'+setup[32:]).hex()


def fields_ok(s):
    return (type(s) is dict and set(s) == FIELDS and s['format'] == 'qproof-taproot-funding-v1'
            and hex_field(s['network'], 64) and hex_field(s['setup_fingerprint'], 128)
            and hex_field(s['txid'], 64) and type(s['vout']) is int and 0 <= s['vout'] <= 0xffffffff
            and type(s['value_sats']) is int and 0 < s['value_sats'] <= 2_100_000_000_000_000
            and hex_field(s['script_pubkey'], 68) and s['script_pubkey'].startswith('5120')
            and type(s['shadow_key_id']) is str and s['shadow_key_id'].startswith('key_')
            and hex_field(s['shadow_key_id'][4:], 96))


def statement_for(setup, funding, der):
    return {'format':'qproof-taproot-funding-v1', 'network':setup[33:65].hex(),
            'setup_fingerprint':setup_id(setup), 'shadow_key_id':key_id(der),
            **{k:funding[k] for k in ('txid','vout','value_sats','script_pubkey')}}


def command(*args):
    return subprocess.run(['openssl', *map(str,args)], capture_output=True, check=True, timeout=15).stdout


def verify_signature(der, sig, s, context=CONTEXT):
    if len(sig) != 17088:
        return False
    with tempfile.TemporaryDirectory() as tmp:
        p = pathlib.Path(tmp)
        (p/'key.der').write_bytes(der)
        (p/'msg').write_bytes(canonical(s))
        (p/'sig').write_bytes(sig)
        try:
            command('pkeyutl','-verify','-rawin','-pubin','-inkey',p/'key.der','-keyform','DER',
                    '-in',p/'msg','-sigfile',p/'sig','-pkeyopt','context-string:'+context)
            return True
        except subprocess.CalledProcessError:
            return False


def verify(s, der, sig, setup, cb, expected):
    """Valid signature and opening relative to independent *caller* pins only.

    expected must come from a trusted pre-compromise setup and independently
    authenticated chain view. This function does not verify that provenance.
    The result is never a Q-Proof standing or consensus verdict.
    """
    try:
        if not fields_ok(s) or not fields_ok(expected) or s != expected:
            return False
        if type(sig) is not bytes or len(sig) != 17088 or type(cb) is not bytes or len(cb) != 65:
            return False
        if s['setup_fingerprint'] != setup_id(setup) or s['network'] != setup[33:65].hex():
            return False
        if s['shadow_key_id'] != key_id(der) or s['shadow_key_id'][4:] != setup[161:209].hex():
            return False
        if not check_adjunct(setup, cb, bytes.fromhex(s['script_pubkey'])):
            return False
        return verify_signature(der, sig, s)
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError):
        return False


def run():
    groups = {}
    def ok(group, predicate):
        if not predicate:
            raise AssertionError(group)
        groups[group] = groups.get(group,0)+1
    with tempfile.TemporaryDirectory() as tmp:
        p = pathlib.Path(tmp)
        def new_key(name):
            priv = p/(name+'.pem')
            command('genpkey','-algorithm','SLH-DSA-SHA2-128f','-out',priv)
            der = command('pkey','-in',priv,'-pubout','-outform','DER')
            return priv,der
        def sign(priv,s,context=CONTEXT):
            (p/'msg').write_bytes(canonical(s))
            return command('pkeyutl','-sign','-rawin','-inkey',priv,'-in',p/'msg','-pkeyopt','context-string:'+context)
        private,der = new_key('ephemeral')
        other,other_der = new_key('other')
        internal = bytes.fromhex('e0dfe2300b0dd746a3f8674dfd4525623639042569d829c7f0eed9602d263e6f')
        base = bytes.fromhex('ccbd66c6f7e8fdab47b3a486f59d28262be857f30d4773f2d5ea47f7761ce0e2')
        setup = manifest(H(b'public fixture salt'),H(b'synthetic chain'),H(b'nonce'),internal,base,hashlib.sha384(der).digest(),dual(b'policy'))
        _,cb,spk = graft(setup)
        funding = {'txid':H(b'synthetic txid').hex(),'vout':3,'value_sats':100_000,'script_pubkey':spk.hex()}
        s = statement_for(setup,funding,der)
        sig = sign(private,s)
        ok('real_slh', len(der)==50 and len(sig)==17088)
        ok('real_slh', verify(s,der,sig,setup,cb,s))
        ok('real_slh', verify(dict(reversed(list(s.items()))),der,sig,setup,cb,s))
        for k,v in {'format':'qproof-taproot-funding-v2','network':'00'*32,'setup_fingerprint':'00'*64,
                    'txid':'00'*32,'vout':4,'value_sats':100_001,'script_pubkey':'5120'+'00'*32,
                    'shadow_key_id':key_id(other_der)}.items():
            bad = {**s,k:v}
            ok('unsigned_mutation', not verify(bad,der,sig,setup,cb,s))
            ok('signed_but_wrong_pin', not verify(bad,der,sign(private,bad),setup,cb,s))
        # Exercise signature verification itself for all otherwise well-formed mutated messages.
        for k,v in {'txid':'00'*32,'vout':4,'value_sats':100_001,'network':'00'*32,
                    'setup_fingerprint':'00'*64,'script_pubkey':'5120'+'00'*32,'shadow_key_id':key_id(other_der)}.items():
            ok('signature_binding', not verify_signature(der,sig,{**s,k:v}))
        ok('signature_binding', not verify_signature(der,sig,s,'QPROOF/TAPROOT-SETUP/v1'))
        ok('signature_binding', not verify(s,der,sign(private,s,'QPROOF/OUTPUT/v5'),setup,cb,s))
        broken = bytes([sig[0]^1])+sig[1:]
        ok('signature_binding', not verify(s,der,broken,setup,cb,s))
        ok('signature_binding', not verify(s,der,sign(other,s),setup,cb,s))
        ok('key_binding', not verify(s,other_der,sign(other,s),setup,cb,s))
        alt = statement_for(setup,funding,other_der)
        ok('key_binding', not verify(alt,other_der,sign(other,alt),setup,cb,alt))
        for i in (0,32,33,65,97,129,161,209,241):
            bad = bytearray(setup); bad[i] ^= 1
            ok('opening_binding', not verify(s,der,sig,bytes(bad),cb,s))
        for i in (0,1,33,64):
            bad = bytearray(cb); bad[i] ^= 1
            ok('opening_binding', not verify(s,der,sig,setup,bytes(bad),s))
        # If a trusted view changes, replay must fail even for a real valid signature.
        ok('view_binding', not verify(s,der,sig,setup,cb,{**s,'txid':'00'*32}))
        ok('view_binding', not verify(s,der,sig,setup,cb,{**s,'value_sats':99_999}))
        for bad in ({**s,'extra':True},{**s,'vout':True},{**s,'value_sats':-1},{**s,'txid':None},
                    {**s,'value_sats':2_100_000_000_000_001},{**s,'vout':2**32},{k:v for k,v in s.items() if k!='txid'}):
            ok('schema', not verify(bad,der,sig,setup,cb,bad))
        ok('schema', not verify(s,der,sig[:-1],setup,cb,s))
        ok('schema', not verify(s,der[:-1],sig,setup,cb,s))
        ok('schema', not verify(s,der,sig,setup,cb[:-1],s))
        ok('schema', not verify(s,der,sig,setup[:-1],cb,s))
        return {'status':'PINNED_FUNDING_SIGNATURE_REFERENCE_PASS','groups':groups,'checks':sum(groups.values()),
                'slh_public_der_bytes':len(der),'signature_bytes':len(sig),'context':CONTEXT,
                'openssl':command('version').decode().strip(),
                'limitations':['synthetic ephemeral keys; no keys or signatures retained','caller supplies independent expected pins and funding view','no transaction parsing, timestamp, role consent or chain validation','no upstream TypeScript interoperability test','no standing, custody or consensus authorization verdict']}


if __name__ == '__main__':
    print(json.dumps(run(),sort_keys=True,indent=2))
