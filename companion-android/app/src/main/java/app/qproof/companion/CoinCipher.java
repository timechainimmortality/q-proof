package app.qproof.companion;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * The coin-file format the Q-Proof engine writes (coinsSeal and coinsOpen in companion-ios/engine/src/engine.ts),
 * byte for byte: "QPC2:" and base64 of salt (32) | commitment (32) | nonce (12) | AES-256-GCM-SIV ciphertext and tag.
 * Keys come from HKDF-SHA256 over the phone's 32-byte coins key and the salt, bound to the network; the commitment
 * means a file opens under exactly one key, and GCM-SIV (RFC 8452) keeps the contents safe even if a nonce repeats.
 * Plain Java on the platform's AES block function and HMAC-SHA256, so it runs synchronously wherever the files are
 * read and written. companion-ios/engine/test checks it against the engine.
 */
public final class CoinCipher {
    private CoinCipher() {}

    public static final String MAGIC = "QPC2:";
    private static final int SALT = 32, COMMIT = 32, NONCE = 12, TAG = 16;

    /** A failure to open a file: wrong key, another network, or a changed or damaged file. */
    public static final class OpenFailed extends Exception {
        public OpenFailed(String message) { super(message); }
    }

    public static String seal(byte[] key, String network, String text, byte[] random) throws GeneralSecurityException {
        if (key.length != 32 || random.length != SALT + NONCE) throw new IllegalArgumentException("Bad key or randomness");
        byte[] salt = Arrays.copyOfRange(random, 0, SALT);
        byte[] nonce = Arrays.copyOfRange(random, SALT, SALT + NONCE);
        byte[] enc = hkdf(key, salt, label("enc", network));
        byte[] commit = hkdf(key, salt, label("commit", network));
        byte[] body = sivEncrypt(enc, nonce, aad(network, salt, commit), text.getBytes(StandardCharsets.UTF_8));
        byte[] all = new byte[SALT + COMMIT + NONCE + body.length];
        System.arraycopy(salt, 0, all, 0, SALT);
        System.arraycopy(commit, 0, all, SALT, COMMIT);
        System.arraycopy(nonce, 0, all, SALT + COMMIT, NONCE);
        System.arraycopy(body, 0, all, SALT + COMMIT + NONCE, body.length);
        return MAGIC + Base64.getEncoder().encodeToString(all);
    }

    public static String open(byte[] key, String network, String sealed) throws GeneralSecurityException, OpenFailed {
        String t = sealed.trim();
        if (!t.startsWith(MAGIC)) throw new OpenFailed("This is not a sealed coin file");
        byte[] all;
        try { all = Base64.getDecoder().decode(t.substring(MAGIC.length())); } catch (IllegalArgumentException e) { throw new OpenFailed("The coin file is damaged"); }
        if (all.length < SALT + COMMIT + NONCE + TAG) throw new OpenFailed("The coin file is damaged");
        byte[] salt = Arrays.copyOfRange(all, 0, SALT);
        byte[] commit = Arrays.copyOfRange(all, SALT, SALT + COMMIT);
        byte[] nonce = Arrays.copyOfRange(all, SALT + COMMIT, SALT + COMMIT + NONCE);
        byte[] body = Arrays.copyOfRange(all, SALT + COMMIT + NONCE, all.length);
        if (!MessageDigest.isEqual(hkdf(key, salt, label("commit", network)), commit)) throw new OpenFailed("The coin file was sealed with a different key");
        byte[] plain = sivDecrypt(hkdf(key, salt, label("enc", network)), nonce, aad(network, salt, commit), body);
        if (plain == null) throw new OpenFailed("The coin file was changed");
        return new String(plain, StandardCharsets.UTF_8);
    }

    private static byte[] label(String what, String network) {
        return ("QPROOF/COINS/v2/" + what + "/" + network).getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] aad(String network, byte[] salt, byte[] commit) {
        byte[] head = (MAGIC + network).getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[head.length + salt.length + commit.length];
        System.arraycopy(head, 0, out, 0, head.length);
        System.arraycopy(salt, 0, out, head.length, salt.length);
        System.arraycopy(commit, 0, out, head.length + salt.length, commit.length);
        return out;
    }

    /** HKDF-SHA256 (RFC 5869), 32 bytes out. */
    static byte[] hkdf(byte[] ikm, byte[] salt, byte[] info) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        mac.update(info);
        mac.update((byte) 1);
        return mac.doFinal();
    }

    // ---- AES-256-GCM-SIV (RFC 8452)

    private static Cipher aes(byte[] key) throws GeneralSecurityException {
        Cipher c = Cipher.getInstance("AES/ECB/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"));
        return c;
    }

    /** The message-authentication key (16 bytes) and the encryption key (32 bytes) for this nonce. */
    private static byte[][] deriveKeys(byte[] key, byte[] nonce) throws GeneralSecurityException {
        Cipher c = aes(key);
        byte[] out = new byte[48];
        for (int i = 0; i < 6; i++) {
            byte[] block = new byte[16];
            block[0] = (byte) i;
            System.arraycopy(nonce, 0, block, 4, NONCE);
            System.arraycopy(c.doFinal(block), 0, out, i * 8, 8);
        }
        return new byte[][] { Arrays.copyOfRange(out, 0, 16), Arrays.copyOfRange(out, 16, 48) };
    }

    private static byte[] tag(byte[] authKey, byte[] encKey, byte[] nonce, byte[] aad, byte[] plain) throws GeneralSecurityException {
        Polyval p = new Polyval(authKey);
        p.update(aad);
        p.update(plain);
        byte[] lengths = new byte[16];
        putLe64(lengths, 0, (long) aad.length * 8);
        putLe64(lengths, 8, (long) plain.length * 8);
        p.block(lengths, 0);
        byte[] s = p.digest();
        for (int i = 0; i < NONCE; i++) s[i] ^= nonce[i];
        s[15] &= 0x7f;
        return aes(encKey).doFinal(s);
    }

    private static byte[] ctr(byte[] encKey, byte[] tag, byte[] in) throws GeneralSecurityException {
        Cipher c = aes(encKey);
        byte[] counter = tag.clone();
        counter[15] |= (byte) 0x80;
        byte[] out = new byte[in.length];
        for (int at = 0; at < in.length; at += 16) {
            byte[] ks = c.doFinal(counter);
            for (int i = 0; i < 16 && at + i < in.length; i++) out[at + i] = (byte) (in[at + i] ^ ks[i]);
            // The first 32 bits count, little-endian, wrapping.
            for (int i = 0; i < 4; i++) { if (++counter[i] != 0) break; }
        }
        return out;
    }

    static byte[] sivEncrypt(byte[] key, byte[] nonce, byte[] aad, byte[] plain) throws GeneralSecurityException {
        byte[][] k = deriveKeys(key, nonce);
        byte[] t = tag(k[0], k[1], nonce, aad, plain);
        byte[] ct = ctr(k[1], t, plain);
        byte[] out = Arrays.copyOf(ct, ct.length + TAG);
        System.arraycopy(t, 0, out, ct.length, TAG);
        return out;
    }

    /** Null when the tag doesn't match. */
    static byte[] sivDecrypt(byte[] key, byte[] nonce, byte[] aad, byte[] body) throws GeneralSecurityException {
        if (body.length < TAG) return null;
        byte[][] k = deriveKeys(key, nonce);
        byte[] t = Arrays.copyOfRange(body, body.length - TAG, body.length);
        byte[] plain = ctr(k[1], t, Arrays.copyOfRange(body, 0, body.length - TAG));
        return MessageDigest.isEqual(tag(k[0], k[1], nonce, aad, plain), t) ? plain : null;
    }

    private static void putLe64(byte[] b, int at, long v) {
        for (int i = 0; i < 8; i++) b[at + i] = (byte) (v >>> (8 * i));
    }

    /**
     * POLYVAL, computed as RFC 8452 Appendix A gives it through GHASH:
     * POLYVAL(H, X) = ByteReverse(GHASH(mulX_GHASH(ByteReverse(H)), ByteReverse(X_1), ...)).
     */
    private static final class Polyval {
        private final long hHi, hLo;
        private long sHi, sLo;

        Polyval(byte[] h) {
            byte[] r = reverse(h);
            long hi = be64(r, 0), lo = be64(r, 8);
            // mulX_GHASH: one bit right in GHASH's order, reducing by 0xE1 || 0^120.
            boolean carry = (lo & 1) != 0;
            lo = (lo >>> 1) | (hi << 63);
            hi = hi >>> 1;
            if (carry) hi ^= 0xE100000000000000L;
            hHi = hi; hLo = lo;
        }

        void update(byte[] data) {
            for (int at = 0; at < data.length; at += 16) {
                if (at + 16 <= data.length) { block(data, at); continue; }
                byte[] last = new byte[16];
                System.arraycopy(data, at, last, 0, data.length - at);
                block(last, 0);
            }
        }

        void block(byte[] b, int at) {
            byte[] r = reverse(Arrays.copyOfRange(b, at, at + 16));
            long xHi = sHi ^ be64(r, 0), xLo = sLo ^ be64(r, 8);
            // GHASH multiply (NIST SP 800-38D, Algorithm 1).
            long zHi = 0, zLo = 0, vHi = hHi, vLo = hLo;
            for (int i = 0; i < 128; i++) {
                long bit = i < 64 ? (xHi >>> (63 - i)) & 1 : (xLo >>> (127 - i)) & 1;
                if (bit != 0) { zHi ^= vHi; zLo ^= vLo; }
                boolean lsb = (vLo & 1) != 0;
                vLo = (vLo >>> 1) | (vHi << 63);
                vHi = vHi >>> 1;
                if (lsb) vHi ^= 0xE100000000000000L;
            }
            sHi = zHi; sLo = zLo;
        }

        byte[] digest() {
            byte[] out = new byte[16];
            for (int i = 0; i < 8; i++) { out[i] = (byte) (sHi >>> (56 - 8 * i)); out[8 + i] = (byte) (sLo >>> (56 - 8 * i)); }
            return reverse(out);
        }

        private static long be64(byte[] b, int at) {
            long v = 0;
            for (int i = 0; i < 8; i++) v = (v << 8) | (b[at + i] & 0xff);
            return v;
        }

        private static byte[] reverse(byte[] b) {
            byte[] out = new byte[b.length];
            for (int i = 0; i < b.length; i++) out[i] = b[b.length - 1 - i];
            return out;
        }
    }
}
