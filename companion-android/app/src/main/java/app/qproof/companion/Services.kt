package app.qproof.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }
fun String.hexBytes(): ByteArray = chunked(2).map { it.toInt(16).toByte() }.toByteArray()
fun randomHex(bytes: Int): String = ByteArray(bytes).also { SecureRandom().nextBytes(it) }.hex()

/**
 * A new AES-256-GCM key in the Android Keystore. With strongBox, in the phone's StrongBox security chip when it has
 * one (Android 9 and later); a phone without one gets an ordinary Keystore key.
 */
internal fun newKeystoreAes(alias: String, strongBox: Boolean): SecretKey {
    fun spec(sb: Boolean) = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .apply { if (sb && android.os.Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(true) }
        .build()
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    if (strongBox && android.os.Build.VERSION.SDK_INT >= 28) {
        try { gen.init(spec(true)); return gen.generateKey() } catch (e: java.security.ProviderException) { /* StrongBoxUnavailableException: no StrongBox */ }
    }
    gen.init(spec(false))
    return gen.generateKey()
}

/** A Keystore alias no key has yet. */
internal fun freshAlias(prefix: String): String {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    var alias: String
    do { alias = prefix + java.util.UUID.randomUUID().toString().replace("-", "") } while (ks.containsAlias(alias))
    return alias
}

/**
 * The one secret: the 32-byte Q-Proof key seed. Encrypted with an AES key that lives in the Android Keystore and
 * never leaves it, so the stored blob is useless off this phone. App backup is off (see the manifest).
 */
class SeedVault(context: Context) {
    private companion object { val LOCK = Any() }
    private val prefs = context.getSharedPreferences("vault", Context.MODE_PRIVATE)
    private val keystore get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** The Keystore alias sealing the current key; a replaced key gets a new alias, so the old one is never touched. */
    private fun alias() = prefs.getString("alias", null) ?: "qproof-seed-key"

    /** Set from the user's StrongBox setting; used whenever a new Keystore key is made for the seed. */
    @Volatile var strongBox = false
    private fun newKey(alias: String): SecretKey = newKeystoreAes(alias, strongBox)

    private fun seal(seedHex: String, key: SecretKey): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        return Base64.encodeToString(cipher.iv + cipher.doFinal(seedHex.toByteArray()), Base64.NO_WRAP)
    }

    /** Reading never creates a key: a missing Keystore key is reported (KeyMissing), not replaced. */
    fun seed(): String? = synchronized(LOCK) {
        val blob = prefs.getString("seed", null) ?: return null
        // No key at all is missing; a key of another type is an unexpected answer, so unsure.
        val key = when (val k = keystore.getKey(alias(), null)) {
            null -> throw KeyMissing()
            is SecretKey -> k
            else -> throw IllegalStateException("The Keystore returned an unexpected key type")
        }
        val bytes = Base64.decode(blob, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)))
    }

    fun stored(): StoredKey = storedKey(runCatching { seed() })

    /** Read from storage alone: true even when the key can't be decrypted or the engine doesn't run. */
    fun hasSeed(): Boolean = synchronized(LOCK) { prefs.contains("seed") }

    /**
     * A commit that fails on disk can still show in this process's copy of the preferences, so a failed commit puts
     * the previous values back before reporting, and a retry never reads the unsaved key as saved.
     */
    private fun commitOrRevert(changes: Map<String, String>) {
        val before = changes.keys.associateWith { prefs.getString(it, null) }
        val edit = prefs.edit(); changes.forEach { (k, v) -> edit.putString(k, v) }
        if (edit.commit()) return
        val undo = prefs.edit(); before.forEach { (k, v) -> if (v == null) undo.remove(k) else undo.putString(k, v) }
        undo.commit()
        throw AppError(KEY_NOT_SAVED)
    }

    /** Never replaces a key this phone already has (see maySaveKey). */
    fun save(seedHex: String) {
        synchronized(LOCK) {
            if (!maySaveKey(hasSeed(), ::seed, seedHex)) return
            val alias = alias()
            val key = keystore.getKey(alias, null) as? SecretKey ?: newKey(alias)
            commitOrRevert(mapOf("seed" to seal(seedHex, key), "alias" to alias))
        }
    }

    /**
     * Only for a stored key that is definitively unusable (see keyRestore). The new key is sealed under a new alias
     * first; then one commit switches to it and keeps the old sealed key and alias as "seed.prev" and "alias.prev".
     * Until that commit the old key stays exactly as it was, and nothing is deleted.
     */
    /**
     * The seed sealed again under a new Keystore key (made in StrongBox when strongBox is set). One commit switches to
     * it; until then the old sealed seed stays as it was.
     */
    fun rewrap() { synchronized(LOCK) {
        val seedHex = seed() ?: return
        val alias = freshAlias("qproof-seed-key-")
        commitOrRevert(mapOf("seed" to seal(seedHex, newKey(alias)), "alias" to alias))
    } }

    /**
     * Removes the seed from this phone (the user keeps the key only in the key words). The Keystore key that sealed it
     * is deleted too, so no copy of the sealed seed could be opened later.
     */
    fun delete() { synchronized(LOCK) {
        val alias = alias()
        if (!prefs.edit().remove("seed").remove("alias").remove("seed.prev").remove("alias.prev").commit()) throw AppError("The key couldn't be removed from this phone. Try again.")
        runCatching { keystore.deleteEntry(alias) }
    } }

    fun replaceUnusable(seedHex: String) { synchronized(LOCK) {
        check(stored() == StoredKey.Unusable) { "The saved key isn't unusable" }
        val ks = keystore
        var alias: String
        do { alias = "qproof-seed-key-" + java.util.UUID.randomUUID().toString().replace("-", "") } while (ks.containsAlias(alias))
        val changes = mutableMapOf("seed" to seal(seedHex, newKey(alias)), "alias" to alias)
        prefs.getString("seed", null)?.let { changes["seed.prev"] = it; changes["alias.prev"] = alias() }
        commitOrRevert(changes)
    } }
}

const val KEY_NOT_SAVED = "The Q-Proof key couldn't be saved on this phone. Try again."
const val RECEIPTS_NOT_READ = "Q-Proof couldn't read the receipts stored on this phone, so nothing was changed. Try again."
const val RECEIPTS_NOT_SAVED = "Q-Proof couldn't save the receipts on this phone. Try again."

/**
 * Coins and receipts, one file per network in the app's private storage; settings in a small file beside them.
 * Receipts reveal a coin's public key, so each coin file is sealed (CoinSeal) under a key only this phone can unwrap.
 */
class Store(context: Context, private val json: Json) {
    private val dir = context.filesDir
    val seal = CoinSeal(context)

    @Serializable data class Settings(
        val network: BitcoinNetwork = BitcoinNetwork.signet,
        val chainServers: Map<String, String> = emptyMap(),
        val publishFingerprints: Boolean = false,
        /** The user's Q-Day, a main-network block height: no commitment timestamped after it gains standing. */
        val qdayHeight: Int? = null,
        /** True: the Q-Proof key isn't kept on this phone; the user enters the 24 key words when it's needed. */
        val keyFromWords: Boolean = false,
        /** The key's public code, kept when the key itself isn't (keyFromWords). Public, safe to store. */
        val savedIdentity: Identity? = null,
        /** True: fingerprint, face or the screen lock each time the app opens. */
        val lockOnOpen: Boolean = false,
        /** True: the Keystore keys guarding the seed and the coins key live in StrongBox when the phone has one. */
        val strongBox: Boolean = false,
    ) {
        fun server(n: BitcoinNetwork) = chainServers[n.name]?.takeIf { it.isNotBlank() } ?: n.defaultServer
    }

    fun loadSettings(): Settings = runCatching { json.decodeFromString<Settings>(File(dir, "settings.json").readText()) }.getOrDefault(Settings())
    /** Written to a temporary file and renamed over the old one, so a failed write leaves the old settings whole. */
    fun save(settings: Settings) {
        val tmp = File(dir, "settings.json.tmp")
        tmp.writeText(json.encodeToString(Settings.serializer(), settings))
        if (!tmp.renameTo(File(dir, "settings.json"))) throw java.io.IOException("settings.json was not replaced")
    }
    /**
     * Null when the file is there but can't be read: then nothing may be written over it (see AppModel.persist).
     * Only the file system's own "no such file" answer counts as no receipts; any other failure to open or read the
     * file (access denied, an I/O error) counts as unreadable.
     */
    fun loadCoins(n: BitcoinNetwork): List<Coin>? {
        val text = try {
            String(java.nio.file.Files.readAllBytes(File(dir, "coins-${n.name}.json").toPath()), Charsets.UTF_8)
        } catch (e: java.nio.file.NoSuchFileException) { return emptyList() } catch (e: Exception) { return null } catch (e: OutOfMemoryError) { return null }
        val plain = seal.open(text, n.name) ?: return null
        return runCatching { json.decodeFromString<List<Coin>>(plain) }.getOrNull()
    }
    /** Any failure, writing the temporary file or renaming it into place, is the one typed error RECEIPTS_NOT_SAVED. */
    fun save(coins: List<Coin>, n: BitcoinNetwork) {
        val saved = try {
            val tmp = File(dir, "coins-${n.name}.json.tmp")
            tmp.writeText(seal.seal(json.encodeToString(kotlinx.serialization.builtins.ListSerializer(Coin.serializer()), coins), n.name))
            tmp.renameTo(File(dir, "coins-${n.name}.json"))
        } catch (e: Exception) { false }
        if (!saved) throw AppError(RECEIPTS_NOT_SAVED)
    }

    /**
     * The shadow public keys named by every receipt on this phone, on every network. A file that exists but can't be
     * read refuses (throws), so a failed read is never taken for "no receipts".
     */
    fun receiptKeys(): Set<String> = BitcoinNetwork.entries.flatMap { n ->
        (loadCoins(n) ?: throw AppError(RECEIPTS_NOT_READ))
            .mapNotNull { c -> c.receipt?.let { r ->
                r["claim"]?.jsonObject?.get("qproof_key")?.jsonPrimitive?.contentOrNull ?: throw AppError(RECEIPTS_NOT_READ)
            } }
    }.toSet()
}

/**
 * Seals the coin files with CoinCipher, the engine's own format (AES-256-GCM-SIV with a key commitment, the same bytes
 * the iPhone app writes). The phone's 32-byte coins key is kept wrapped by an AES key in the Android Keystore (in
 * StrongBox when strongBox is set and the phone has one), so the stored blob is useless off this phone. A file written
 * before sealing began has no prefix; it is read once as it is and sealed by the next save. The key is created only
 * when a file is written.
 */
class CoinSeal(context: Context) {
    private companion object { val LOCK = Any() }
    private val prefs = context.getSharedPreferences("coins-key", Context.MODE_PRIVATE)
    private val keystore get() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    @Volatile var strongBox = false

    private fun wrap(raw: ByteArray, key: SecretKey): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key)
        return Base64.encodeToString(c.iv + c.doFinal(raw), Base64.NO_WRAP)
    }

    /** Null when there is no key yet and create is false, or when the Keystore can't unwrap the key now. */
    private fun key(create: Boolean): ByteArray? = synchronized(LOCK) {
        val blob = prefs.getString("key", null)
        if (blob != null) {
            return try {
                val wrapKey = keystore.getKey(prefs.getString("alias", null) ?: return null, null) as? SecretKey ?: return null
                val b = Base64.decode(blob, Base64.NO_WRAP)
                val c = Cipher.getInstance("AES/GCM/NoPadding")
                c.init(Cipher.DECRYPT_MODE, wrapKey, GCMParameterSpec(128, b.copyOfRange(0, 12)))
                c.doFinal(b.copyOfRange(12, b.size)).takeIf { it.size == 32 }
            } catch (e: Exception) { null }
        }
        if (!create) return null
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val alias = freshAlias("qproof-coins-wrap-")
        val wrapped = wrap(raw, newKeystoreAes(alias, strongBox))
        if (!prefs.edit().putString("key", wrapped).putString("alias", alias).commit()) return null
        raw
    }

    /** The coins key wrapped again under a new Keystore key (in StrongBox when strongBox is set). */
    fun rewrap() { synchronized(LOCK) {
        val old = prefs.getString("alias", null) ?: return
        val raw = key(create = false) ?: throw AppError("Android couldn't unlock the coins key. Try again.")
        val alias = freshAlias("qproof-coins-wrap-")
        if (!prefs.edit().putString("key", wrap(raw, newKeystoreAes(alias, strongBox))).putString("alias", alias).commit()) {
            throw AppError("The setting couldn't be saved. Try again.")
        }
        runCatching { keystore.deleteEntry(old) }
    } }

    fun seal(plain: String, network: String): String {
        val key = key(create = true) ?: throw AppError(RECEIPTS_NOT_SAVED)
        return CoinCipher.seal(key, network, plain, ByteArray(44).also { SecureRandom().nextBytes(it) })
    }

    /** Null when a sealed file can't be opened (no key, a wrong key, or a changed file): then it counts as unreadable. */
    fun open(text: String, network: String): String? {
        if (!text.startsWith(CoinCipher.MAGIC)) return text
        return try { CoinCipher.open(key(create = false) ?: return null, network, text) } catch (e: Exception) { null }
    }
}

class ChainError(message: String) : Exception(message)

/** Like runCatching(...).getOrNull(), but cancellation still propagates. */
internal inline fun <T> catching(block: () -> T): T? =
    try { block() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }

/** One main-network header sync at a time on this phone. */
private val syncLock = kotlinx.coroutines.sync.Mutex()
/**
 * Within one refresh pass, every coin is checked against that pass's one header sync, and its
 * outcome (failure included) is reused for that pass only. The pass is carried in the refresh coroutine's context, so
 * a Verify or a hand-on that runs meanwhile always syncs afresh. No clock is involved.
 */
class RefreshPass : kotlin.coroutines.AbstractCoroutineContextElement(Key) {
    companion object Key : kotlin.coroutines.CoroutineContext.Key<RefreshPass>
    @Volatile internal var result: Result<List<String>>? = null
}

/**
 * Reads Bitcoin data from an Esplora server (mempool.space for the chosen network by default). The server only
 * answers questions: receipts are checked by the engine against the transaction bytes. On signet and testnet4 the
 * engine takes the block roots fetched here as given (the companion's test-network policy), and checks timestamps
 * against the main network's roots, where the public calendars attest. On the main network it refuses fetched
 * roots and uses only headers it validates from a pinned checkpoint (mainnetHeaders).
 */
class Chain(
    private val base: String,
    private val network: BitcoinNetwork,
    private val json: Json,
    private val engine: Engine? = null,
    private val prefs: android.content.SharedPreferences? = null,
    /** The user's Q-Day (a main-network height), passed to the engine with every check; null when none is set. */
    private val qday: Int? = null,
) {
    internal suspend fun get(path: String): String = withContext(Dispatchers.IO) {
        val conn = URL(base.trimEnd('/') + "/" + path).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000; conn.readTimeout = 15_000
        try {
            val code = conn.responseCode
            if (code == 404 || code == 400) throw ChainError("Bitcoin doesn't know this transaction or address yet.")
            if (code != 200) throw ChainError("The chain server answered $code. Try again, or change the server in Key.")
            conn.inputStream.bufferedReader().use { it.readText() }.trim()
        } finally { conn.disconnect() }
    }

    data class TxStatus(val confirmed: Boolean, val blockHeight: Int?)
    data class Outspend(val spent: Boolean, val txid: String?)

    suspend fun txHex(txid: String) = get("tx/$txid/hex")
    suspend fun tipHeight() = get("blocks/tip/height").toInt()

    suspend fun status(txid: String): TxStatus {
        val o = json.parseToJsonElement(get("tx/$txid/status")).jsonObject
        return TxStatus(o["confirmed"]!!.jsonPrimitive.boolean, o["block_height"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
    }

    suspend fun outspend(txid: String, vout: Int): Outspend {
        val o = json.parseToJsonElement(get("tx/$txid/outspend/$vout")).jsonObject
        return Outspend(o["spent"]!!.jsonPrimitive.boolean, o["txid"]?.jsonPrimitive?.contentOrNull)
    }

    /** Transaction ids touching an address, and whether any of them spends from it (its public key is then known). */
    suspend fun addressTxs(address: String): List<Pair<String, Boolean>> =
        json.parseToJsonElement(get("address/$address/txs")).jsonArray.map { tx ->
            val o = tx.jsonObject
            val spendsFrom = (o["vin"] as? JsonArray).orEmpty().any {
                it.jsonObject["prevout"]?.let { p -> (p as? kotlinx.serialization.json.JsonObject)?.get("scriptpubkey_address")?.jsonPrimitive?.contentOrNull } == address
            }
            o["txid"]!!.jsonPrimitive.content to spendsFrom
        }

    data class Utxo(val txid: String, val vout: Int, val confirmed: Boolean, val blockHeight: Int?)

    /** The address's unspent outputs in one request (much faster than walking its history). */
    suspend fun utxos(address: String): List<Utxo> = json.parseToJsonElement(get("address/$address/utxo")).jsonArray.map {
        val o = it.jsonObject
        val st = o["status"]!!.jsonObject
        Utxo(o["txid"]!!.jsonPrimitive.content, o["vout"]!!.jsonPrimitive.int, st["confirmed"]!!.jsonPrimitive.boolean,
            st["block_height"]?.jsonPrimitive?.contentOrNull?.toIntOrNull())
    }

    suspend fun addressExposed(address: String) = addressTxs(address).any { it.second }

    /** The block's Merkle root in internal byte order: bytes 36..<68 of the 80-byte header. */
    private suspend fun merkleRoot(height: Int): String {
        val hash = get("block-height/$height")
        val header = get("block/$hash/header")
        if (header.length != 160) throw ChainError("The chain server sent a bad block header.")
        return header.substring(72, 136)
    }

    /** Fetches the headers at heights first through last from Esplora's block JSON, ten per request, as hex. */
    internal suspend fun fetchHeaders(first: Int, last: Int, engine: Engine): List<String> {
        val out = mutableListOf<String>()
        var next = first
        while (next <= last) {
            val top = minOf(next + 9, last)
            val blocks = json.parseToJsonElement(get("blocks/$top")).jsonArray
                .filter { it.jsonObject["height"]!!.jsonPrimitive.int in next..top }
                .sortedBy { it.jsonObject["height"]!!.jsonPrimitive.int }
            if (blocks.isEmpty() || blocks[0].jsonObject["height"]!!.jsonPrimitive.int != next) throw ChainError("The chain server skipped blocks.")
            out.addAll(engine.call("headersFromBlocks", JsonObject(mapOf("blocks" to JsonArray(blocks)))).jsonArray.map { it.jsonPrimitive.content })
            next += blocks.size
        }
        return out
    }

    /**
     * The chain a server offers: the held headers up to a point it still agrees with, then the server's own. Tries a
     * day back, then two weeks, then from the checkpoint, so a deep reorg is followed too.
     */
    private suspend fun offer(held: List<String>, base: Int, engine: Engine): Pair<List<String>, Pair<Int, String>?> {
        val serverTip = tipHeight()
        if (serverTip <= base || serverTip - base > 400_000) return emptyList<String>() to null
        for (back in listOf(144, 2016, Int.MAX_VALUE)) {
            val keep = if (back == Int.MAX_VALUE) 0 else maxOf(0, held.size - back)
            val target = minOf(serverTip, base + held.size + 5_000)
            val offered = held.take(keep) + fetchHeaders(base + keep + 1, target, engine)
            if (catching { engine.call("validateHeaders", JsonObject(mapOf("headers" to JsonArray(offered.map { JsonPrimitive(it) })))) } != null) {
                // Complete only if this server itself delivered headers up to the tip it reported, and its block hash at
                // that tip is the hash of the validated chain there.
                if (offered.size <= keep || base + offered.size != serverTip) return offered to null
                val mine = catching {
                    engine.call("hashAt", JsonObject(mapOf("headers" to JsonArray(offered.map { JsonPrimitive(it) }), "height" to JsonPrimitive(serverTip))))
                        .jsonObject["hash"]?.jsonPrimitive?.contentOrNull
                }
                val theirs = catching { get("block-height/$serverTip") }
                return offered to (if (mine != null && mine == theirs) serverTip to theirs else null)
            }
        }
        return emptyList<String>() to null
    }

    /**
     * Main network: block headers above the engine's pinned checkpoint, kept on the device (headers are public).
     * Each sync asks the chosen server and two independent public ones, and the engine keeps whichever chain (held or
     * offered) carries the most proof of work: a server can withhold blocks but can't move the
     * phone onto a lighter branch, a reorg to a heavier one is followed back as far as the checkpoint, and syncs never overlap. At most
     * 5,000 new headers per sync, and a tip no more than 400,000 above the checkpoint, so a lying server can't make
     * the phone do unbounded work. The engine validates every header (link, difficulty, proof of work).
     */
    suspend fun mainnetHeaders(): List<String> {
        val pass = kotlin.coroutines.coroutineContext[RefreshPass]
        return syncLock.withLock {
            pass?.result?.let { return@withLock it.getOrThrow() }
            val result = try { Result.success(syncHeaders()) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { Result.failure(e) }
            pass?.result = result
            result.getOrThrow()
        }
    }

    /** Just after a new block, one server can have it before the others: the same rule is applied again once, after a short wait. */
    private suspend fun syncHeaders(): List<String> =
        try { syncHeadersOnce() } catch (e: ChainError) { kotlinx.coroutines.delay(15_000); syncHeadersOnce() }

    private suspend fun syncHeadersOnce(): List<String> = run {
        val engine = engine ?: throw ChainError("No engine to check block headers.")
        val base = engine.call("mainnetCheckpoint", JsonObject(emptyMap())).jsonObject["height"]!!.jsonPrimitive.int
        val key = "qproof-mainnet-headers-v1-$base"
        fun arr(h: List<String>) = JsonArray(h.map { JsonPrimitive(it) })
        var held = prefs?.getString(key, null)?.split(',')?.filter { it.isNotEmpty() }.orEmpty()
        if (catching { engine.call("validateHeaders", JsonObject(mapOf("headers" to arr(held)))) } == null) held = emptyList()
        val first = if (network == BitcoinNetwork.mainnet) this.base else BitcoinNetwork.mainnet.defaultServer
        // The sync succeeds only if at least one server delivered its whole chain to the tip it
        // reported, and the chain kept reaches at least that far; otherwise the check fails and Protected is withdrawn.
        val tips = mutableListOf<Pair<Int, String>>()
        for (server in listOf(first, BitcoinNetwork.mainnet.defaultServer, "https://blockstream.info/api").distinct()) {
            val (offered, tip) = catching { Chain(server, BitcoinNetwork.mainnet, json).offer(held, base, engine) }
                ?: (emptyList<String>() to null)
            if (offered.isEmpty()) continue
            if (tip != null) tips += tip
            val chosen = engine.call("selectHeaders", JsonObject(mapOf("held" to arr(held), "offered" to arr(offered)))).jsonObject
            held = chosen["headers"]!!.jsonArray.map { it.jsonPrimitive.content }
        }
        // The head of the chain kept must be the verified tip of at least two independent servers
        // (same height, same block hash), and every tip a server verified must lie on that chain. One server alone,
        // however consistent, can be serving an abandoned branch; a lower or disagreeing tip leaves the suffix above
        // it unconfirmed. Only such a sync replaces what the phone has stored.
        val head = base + held.size
        val onChain = tips.map { (h, hash) ->
            val mine = catching {
                engine.call("hashAt", JsonObject(mapOf("headers" to arr(held), "height" to JsonPrimitive(h)))).jsonObject["hash"]?.jsonPrimitive?.contentOrNull
            }
            Triple(h, hash, mine != null && mine == hash)
        }
        val agree = onChain.isNotEmpty() && onChain.all { it.third }
        val atHead = onChain.count { it.third && it.first == head }
        if (!agree || atHead < 2) throw ChainError("The chain servers did not agree on the latest block.")
        prefs?.edit()?.putString(key, held.joinToString(","))?.apply()
        held
    }

    /** Everything a check needs, fetched up front: transactions with Merkle branches, and the block roots. */
    suspend fun chainData(txids: List<String>, heights: List<Int>, knownHex: Map<String, String> = emptyMap()): ChainData {
        val tip = tipHeight()
        val wanted = (if (network == BitcoinNetwork.mainnet) heights.filter { it <= tip } else emptyList()).toMutableSet()
        val txs = mutableMapOf<String, ChainData.Tx>()
        for (txid in txids.toSet()) {
            val hex = knownHex[txid] ?: txHex(txid)
            var inclusion: ChainData.Inclusion? = null
            if (status(txid).confirmed) {
                val p = json.parseToJsonElement(get("tx/$txid/merkle-proof")).jsonObject
                inclusion = ChainData.Inclusion(p["block_height"]!!.jsonPrimitive.int, p["pos"]!!.jsonPrimitive.int,
                    p["merkle"]!!.jsonArray.map { it.jsonPrimitive.content })
                wanted += inclusion.height
            }
            txs[txid] = ChainData.Tx(hex, inclusion)
        }
        val roots = wanted.associate { it.toString() to merkleRoot(it) }
        // Public OpenTimestamps calendars attest on Bitcoin's main chain, so on a test network the timestamp
        // heights are main-network heights: their roots and tip come from the main network's server.
        var anchor: ChainData.Anchor? = null
        if (network != BitcoinNetwork.mainnet && heights.isNotEmpty()) {
            val main = Chain(BitcoinNetwork.mainnet.defaultServer, BitcoinNetwork.mainnet, json)
            val mainTip = main.tipHeight()
            anchor = ChainData.Anchor(mainTip, heights.toSet().filter { it <= mainTip }.associate { it.toString() to main.merkleRoot(it) })
        }
        val headers = if (network == BitcoinNetwork.mainnet && engine != null) mainnetHeaders() else null
        val history = if (network == BitcoinNetwork.mainnet && engine != null) historyRuns(txs.values.mapNotNull { it.inclusion?.height }.toSet()) else null
        return ChainData(network.name, tip, roots, txs, anchor, headers, history, qday)
    }

    /**
     * Main network, blocks before the checkpoint (issue #2). For each such height the engine's historyRange names the
     * headers to fetch: from that block up to the next block whose height is a multiple of 2016. They come from
     * Esplora's block JSON as for the headers above the checkpoint, and the engine accepts them only if they link hash by
     * hash to the hash it pins there, so a server can withhold them but not forge them. The chosen server is asked first,
     * then the two public ones. A run is kept on the device (headers are public) only when it links within itself and
     * another server names the same hash at its top block, so later checks need no fetch. A height whose run can't be
     * fetched is left out: the engine then reports only that coin as not yet confirmed.
     */
    private suspend fun historyRuns(heights: Set<Int>): List<ChainData.HistoryRun>? {
        val engine = engine ?: return null
        val runs = mutableListOf<ChainData.HistoryRun>()
        val first = if (network == BitcoinNetwork.mainnet) this.base else BitcoinNetwork.mainnet.defaultServer
        val servers = listOf(first, BitcoinNetwork.mainnet.defaultServer, "https://blockstream.info/api").distinct()
        for (height in heights.sorted()) {
            val range = catching { engine.call("historyRange", JsonObject(mapOf("height" to JsonPrimitive(height)))).jsonObject["range"] }
            if (range == null || range is JsonNull) continue
            val start = range.jsonObject["start"]!!.jsonPrimitive.int
            val count = range.jsonObject["count"]!!.jsonPrimitive.int
            if (count <= 0) continue
            val end = start + count
            // A run for a lower height in the same period already covers this one.
            if (runs.any { it.start <= start && it.start + it.headers.size >= end }) continue
            val key = "qproof-mainnet-history-v1-${end - 1}"
            val kept = prefs?.getString(key, null)?.split(':', limit = 2)?.takeIf { it.size == 2 }?.let { (s, h) ->
                s.toIntOrNull()?.let { ChainData.HistoryRun(it, h.split(',')) }
            }
            if (kept != null && kept.start <= start && kept.start + kept.headers.size == end && linked(kept.headers)) {
                runs += kept
                continue
            }
            for ((i, server) in servers.withIndex()) {
                val headers = catching { Chain(server, BitcoinNetwork.mainnet, json).fetchHeaders(start, end - 1, engine) }
                if (headers == null || headers.size != count || !linked(headers)) continue
                runs += ChainData.HistoryRun(start, headers)
                val theirs = catching { Chain(servers[(i + 1) % servers.size], BitcoinNetwork.mainnet, json).get("block-height/${end - 1}") }
                if (theirs != null && theirs == blockHash(headers.last())) prefs?.edit()?.putString(key, "$start:" + headers.joinToString(","))?.apply()
                break
            }
        }
        return runs.ifEmpty { null }
    }

    private companion object {
        fun bytes(hex: String): ByteArray? {
            if (hex.length % 2 != 0) return null
            return try { ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() } } catch (e: NumberFormatException) { null }
        }
        fun sha256d(b: ByteArray): ByteArray = java.security.MessageDigest.getInstance("SHA-256").let { it.digest(it.digest(b)) }
        /** The block hash in display order, as Esplora names it. */
        fun blockHash(header: String): String? {
            val h = bytes(header)?.takeIf { it.size == 80 } ?: return null
            return sha256d(h).reversed().joinToString("") { "%02x".format(it) }
        }
        /** True if every header names the hash of the one before it (a cheap check before keeping a run; the engine checks again). */
        fun linked(headers: List<String>): Boolean {
            var prev: ByteArray? = null
            for (hx in headers) {
                val h = bytes(hx)?.takeIf { it.size == 80 } ?: return false
                if (prev != null && !h.copyOfRange(4, 36).contentEquals(prev)) return false
                prev = sha256d(h)
            }
            return true
        }
    }
}

/**
 * Gets a receipt's fingerprint timestamped with the public OpenTimestamps calendars, straight from the phone. The
 * calendars see 32 bytes (the fingerprint hashed with a random nonce) and nothing else.
 */
class Timestamper(private val engine: Engine) {
    companion object {
        val calendars = listOf(
            "https://a.pool.opentimestamps.org",
            "https://b.pool.opentimestamps.org",
            "https://a.pool.eternitywall.com",
            "https://ots.btc.catallaxy.com",
        )
        const val MAX_REPLY = 65_536
        const val MAX_UPGRADE_REQUESTS = 8
        /** Largest proof kept: 64 KiB once decoded, the most the core accepts. */
        const val MAX_PROOF_BYTES = 65_536
        fun fits(proof: String): Boolean = (catching { Base64.decode(proof, Base64.DEFAULT).size } ?: Int.MAX_VALUE) <= MAX_PROOF_BYTES
        /** A pending proof names the calendar behind the pool, so upgrades may also ask these. */
        val upgradeCalendars = calendars + listOf(
            "https://alice.btc.calendar.opentimestamps.org",
            "https://bob.btc.calendar.opentimestamps.org",
            "https://finney.calendar.eternitywall.com",
            "https://btc.calendar.catallaxy.com",
        )
    }

    private suspend fun http(url: String, body: ByteArray? = null): ByteArray? = withContext(Dispatchers.IO) {
        val conn = catching { URL(url).openConnection() as HttpURLConnection } ?: return@withContext null
        // No redirects (an allowed calendar can't send the phone elsewhere; a 3xx is a failure),
        // reading stops at the first byte past 64 KiB, and the whole request has 30 seconds: a watchdog closes the
        // connection when time is up or the coroutine is cancelled, which wakes a blocked read.
        val watchdog = launch { try { delay(30_000) } finally { conn.disconnect() } }
        try {
            catching {
                conn.instanceFollowRedirects = false
                conn.connectTimeout = 15_000; conn.readTimeout = 15_000
                conn.setRequestProperty("Accept", "application/vnd.opentimestamps.v1")
                conn.setRequestProperty("User-Agent", "qproof-android")
                if (body != null) { conn.requestMethod = "POST"; conn.doOutput = true; conn.outputStream.use { it.write(body) } }
                if (conn.responseCode != 200 || conn.contentLengthLong > MAX_REPLY) null
                else conn.inputStream.use { input ->
                    val out = java.io.ByteArrayOutputStream()
                    val buf = ByteArray(8192)
                    var ok = true
                    while (true) {
                        ensureActive()
                        val n = input.read(buf); if (n < 0) break
                        if (out.size() + n > MAX_REPLY) { ok = false; break }
                        out.write(buf, 0, n)
                    }
                    if (ok) out.toByteArray() else null
                }
            }
        } finally { watchdog.cancel(); conn.disconnect() }
    }

    suspend fun start(digest: String): StampState {
        val nonce = randomHex(16)
        val submit = engine.otsBegin(digest, nonce).hexBytes()
        val replies = coroutineScope { calendars.map { c -> async { http("$c/digest", submit) } }.awaitAll().filterNotNull() }
        var proof: String? = null
        for (r in replies.sortedBy { it.size }) catching { // smallest first
            engine.otsAddReply(proof, digest, nonce, r.hex()) }?.let { if (fits(it)) proof = it }
        if (proof == null) throw ChainError("No timestamp calendar answered. Q-Proof tries again next time it refreshes.")
        return StampState(nonce, proof, replies.size, emptyList(), System.currentTimeMillis())
    }

    /** Asks each pending calendar whether the fingerprint is in a block yet. Only known calendars are contacted. */
    suspend fun upgrade(state: StampState): StampState {
        var proof = state.proof ?: return state
        val pending = catching { engine.otsPending(proof) } ?: return state
        // Each calendar and message once per pass, at most MAX_UPGRADE_REQUESTS, in an order
        // shuffled each pass so no fixed order can starve a branch; a proof grown past what the core accepts is not kept.
        val asks = pending.filter { it.uri.trimEnd('/') in upgradeCalendars }
            .distinctBy { it.uri.trimEnd('/') + "/timestamp/" + it.msgHex }
            .shuffled().take(MAX_UPGRADE_REQUESTS)
        for (p in asks) {
            val reply = http(p.uri.trimEnd('/') + "/timestamp/" + p.msgHex) ?: continue
            catching { engine.otsUpgrade(proof, p.msgHex, reply.hex()) }?.let { if (it.changed && fits(it.proof)) proof = it.proof }
        }
        val heights = catching { engine.otsHeights(proof) } ?: state.heights
        return state.copy(proof = proof, heights = heights, lastChecked = System.currentTimeMillis())
    }
}
