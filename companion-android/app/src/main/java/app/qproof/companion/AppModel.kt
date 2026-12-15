package app.qproof.companion

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class AppError(message: String) : Exception(message)

const val WORDS_NEEDED = "Your Q-Proof key isn't kept on this phone. Enter your 24 key words, then try again."

/** Everything the screens show, and every action they take. Screens stay thin; this is the app's one brain. */
class AppModel(app: Application) : AndroidViewModel(app) {
    val engine = Engine(app)
    private val json = engine.json
    private val store = Store(app, json)
    private val vault = SeedVault(app)

    var identity by mutableStateOf<Identity?>(null); private set
    var coins by mutableStateOf<List<Coin>>(emptyList()); private set
    var settings by mutableStateOf(Store.Settings()); private set
    var tipHeight by mutableStateOf<Int?>(null); private set
    var refreshing by mutableStateOf(false); private set
    var started by mutableStateOf(false); private set
    var startError by mutableStateOf<String?>(null); private set
    /** Whether this phone holds a key, loaded or not. */
    var keyStored by mutableStateOf(false); private set
    /** A Retry after a failed start failed too: then the start page also offers restoring from the key words. */
    var retryFailed by mutableStateOf(false); private set
    var demo = false; private set

    val network get() = settings.network
    private val chain get() = Chain(settings.server(network), network, json, engine, getApplication<Application>().getSharedPreferences("qproof-headers", 0), settings.qdayHeight)

    // ---- Start

    private var starting: Job? = null

    /** Loads everything once; a second call while the first still runs (the screen was rotated, say) does nothing. */
    fun bootstrap() {
        if (starting?.isActive == true) return
        starting = viewModelScope.launch { load() }
    }

    private suspend fun load() {
        settings = store.loadSettings()
        store.seal.strongBox = settings.strongBox
        vault.strongBox = settings.strongBox
        locked = settings.lockOnOpen
        coins = loadCoinsOf(network)
        keyStored = withContext(Dispatchers.IO) { vault.hasSeed() }
        val saved = settings.savedIdentity
        try {
            // Key kept only in the words: its public code is enough to start; the key comes from the words when needed.
            if (settings.keyFromWords && saved != null) identity = saved
            else withContext(Dispatchers.IO) { vault.seed() }?.let { identity = engine.identity(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Android's own sandbox errors mean nothing to a reader; the engine's messages are written for one.
            startError = when (e) {
                is EngineError -> e.message
                is java.security.GeneralSecurityException -> "Android couldn't unlock the saved key. Try again."
                else -> "The Q-Proof engine didn't start. Try again."
            }
        }
        started = true
        if (startError == null) refresh()
    }

    /** After a failed start: a fresh engine, then everything is loaded again. */
    fun retryStart() {
        if (starting?.isActive == true) return
        started = false
        startError = null
        starting = viewModelScope.launch { engine.reset(); load(); retryFailed = startError != null }
    }

    /**
     * After Retry has failed: the key words bring the key back. A stored key that works is kept and loaded; one that is
     * definitively unusable is replaced once the words are accepted; one that merely couldn't be read just now is left
     * alone, with "try again" (see keyRestore).
     */
    suspend fun restoreAfterFailedStart(words: String) {
        if (identity != null || !keyStored || startError == null || !retryFailed) return
        val next = engine.wordsToSeed(words)
        val stored = withContext(Dispatchers.IO) { vault.stored() }
        identity = when (keyRestore(stored)) {
            KeyRestore.Refuse -> throw AppError("Android couldn't unlock the saved key. Try again.")
            KeyRestore.UseStored -> engine.identity((stored as StoredKey.Works).seed)
            KeyRestore.Save, KeyRestore.Replace -> {
                val id = ownKey(engine.identity(next))
                // Once the key is written the model must say so, even if the caller goes away.
                withContext(kotlinx.coroutines.NonCancellable) {
                    withContext(Dispatchers.IO) { if (stored is StoredKey.None) vault.save(next) else vault.replaceUnusable(next) }
                    identity = id
                    keyStored = true
                    startError = null
                    retryFailed = false
                }
                id
            }
        }
        keyStored = true
        startError = null
        retryFailed = false
        refresh()
    }

    /**
     * Restored words must be this phone's own key: when the phone holds receipts, the restored key must be the one
     * they name. Words for another valid key are refused, and nothing is saved.
     */
    private suspend fun ownKey(id: Identity): Identity {
        val named = withContext(Dispatchers.IO) { store.receiptKeys() } + coins.mapNotNull {
            it.receipt?.get("claim")?.jsonObject?.get("qproof_key")?.jsonPrimitive?.contentOrNull
        }
        // The receipts on this phone name one key; if they name more than one, no words are taken on their say-so.
        if (named.isNotEmpty() && named != setOf(id.publicKey)) throw AppError(OTHER_KEY)
        return id
    }

    fun startDemo() = viewModelScope.launch {
        demo = true
        settings = settings.copy(network = BitcoinNetwork.signet)
        try {
            identity = engine.identity(Demo.SEED)
            coins = Demo.coins(identity!!.publicKey)
        } catch (e: Exception) { startError = e.message }
        tipHeight = 334_640
        started = true
    }

    /**
     * Set when this network's coin file is there but couldn't be read. Then the coin list is not this network's
     * holdings: the file is never written over, coins can't be added or restored, backups aren't made, and no
     * verdict is given that depends on the receipts this phone holds. Coins shows it with Retry, which reads again.
     */
    var receiptsUnavailable by mutableStateOf(false)
        private set
    private fun loadCoinsOf(n: BitcoinNetwork): List<Coin> {
        val loaded = store.loadCoins(n)
        receiptsUnavailable = loaded == null
        return loaded ?: emptyList()
    }
    private fun requireReceipts() { if (receiptsUnavailable) throw AppError(RECEIPTS_NOT_READ) }
    /** Reads this network's receipts again, after they couldn't be read. */
    suspend fun retryReceipts() {
        if (!receiptsUnavailable || demo || switching) return
        refreshJob?.join()
        coins = loadCoinsOf(network)
        if (!receiptsUnavailable) refresh()
    }
    /** Set when the last save of the receipts failed; Coins shows it until a save succeeds. */
    var receiptsNotSaved by mutableStateOf(false)
        private set
    /** Refuses while the receipts are unavailable, so no change is ever reported as saved when it wasn't. */
    private fun persist() {
        if (!started || demo) return
        requireReceipts()
        try { store.save(coins, network); receiptsNotSaved = false } catch (e: AppError) { receiptsNotSaved = true; throw e }
    }
    private fun seed(): String = when {
        demo -> Demo.SEED
        settings.keyFromWords -> wordsSeed ?: run { wordsPrompt = true; throw AppError(WORDS_NEEDED) }
        else -> vault.seed() ?: throw AppError("This phone has no Q-Proof key.")
    }

    // ---- Where the key is kept, the lock, StrongBox and Q-Day

    /** The key rebuilt from the words, held in memory only until the app goes to the background. */
    @Volatile private var wordsSeed: String? = null
    /** True while the key words entered this session are held (only when the key isn't kept on the phone). */
    var wordsEntered by mutableStateOf(false); private set
    /** Set when something needed the key and the words weren't entered: the app then asks for them where you are. */
    var wordsPrompt by mutableStateOf(false)
    /** True while the app waits for the fingerprint, face or screen lock (only when the user turned the lock on). */
    var locked by mutableStateOf(false); private set
    val keyOnPhone get() = !settings.keyFromWords

    private fun saveSettings(next: Store.Settings) {
        if (!demo) store.save(next)
        settings = next
    }

    /** The key words, checked against this phone's key, then held for this session. */
    suspend fun enterWords(words: String) {
        val next = engine.wordsToSeed(words)
        if (engine.identity(next) != identity) throw AppError("These key words are for a different Q-Proof key, so they weren't used.")
        wordsSeed = next
        wordsEntered = true
        wordsPrompt = false
    }

    /** Stops keeping the key on this phone. The words are checked first, so they are known to bring it back. */
    suspend fun keepKeyInWordsOnly(words: String) {
        val current = identity ?: return
        if (!keyOnPhone) return
        val next = engine.wordsToSeed(words)
        if (engine.identity(next) != current) throw AppError("These key words are for a different Q-Proof key, so nothing was changed.")
        withContext(kotlinx.coroutines.NonCancellable) {
            saveSettings(settings.copy(keyFromWords = true, savedIdentity = current))
            withContext(Dispatchers.IO) { vault.delete() }
            keyStored = false
            wordsSeed = next
            wordsEntered = true
        }
    }

    /** Keeps the key on this phone again. Needs the words entered this session. */
    suspend fun keepKeyOnPhone() {
        if (keyOnPhone) return
        val s = wordsSeed ?: throw AppError(WORDS_NEEDED)
        withContext(kotlinx.coroutines.NonCancellable) {
            withContext(Dispatchers.IO) { vault.save(s) }
            keyStored = true
            saveSettings(settings.copy(keyFromWords = false, savedIdentity = null))
            forgetWords()
        }
    }

    fun forgetWords() {
        wordsSeed = null
        wordsEntered = false
    }

    /** True while Q-Proof's own fingerprint or screen-lock prompt is open; the app's stopping then isn't leaving it. */
    @Volatile var promptOpen = false

    /** Going to the background: the words' key is dropped, and the lock (when on) closes. */
    fun wentToBackground() {
        if (promptOpen) return
        forgetWords()
        if (settings.lockOnOpen && started) locked = true
    }

    /** Called once the fingerprint, face or screen lock has been confirmed. */
    fun unlocked() { locked = false }

    /** The screen confirms the fingerprint, face or screen lock before calling this. */
    fun setLockOnOpen(on: Boolean) = saveSettings(settings.copy(lockOnOpen = on))

    /** The Keystore keys guarding the seed and the coins key are made again, in StrongBox when asked and available. */
    suspend fun setStrongBox(on: Boolean) {
        if (on == settings.strongBox) return
        withContext(Dispatchers.IO) {
            store.seal.strongBox = on
            vault.strongBox = on
            try {
                store.seal.rewrap()
                if (vault.hasSeed()) vault.rewrap()
            } catch (e: Exception) {
                store.seal.strongBox = settings.strongBox
                vault.strongBox = settings.strongBox
                throw if (e is AppError) e else AppError("Android couldn't move the keys. Nothing was changed. Try again.")
            }
        }
        saveSettings(settings.copy(strongBox = on))
    }

    /**
     * Only for a phone whose screen lock was removed after the lock was turned on: Android can't ask any more,
     * so the lock is turned off rather than shutting the person out of their receipts.
     */
    fun openWithoutLock() {
        val keyguard = getApplication<Application>().getSystemService(android.content.Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
        if (keyguard.isDeviceSecure) return
        setLockOnOpen(false)
        locked = false
    }

    /** True when the 24 words make a valid key (the checksum adds up). Says nothing about whose key it is. */
    suspend fun wordsAreValid(words: String): Boolean = runCatching { engine.wordsToSeed(words) }.isSuccess

    /** Empty clears the Q-Day; anything else must be a block height. False when the text isn't one. */
    fun setQday(text: String): Boolean {
        val t = text.trim()
        val h = if (t.isEmpty()) null else t.toIntOrNull()?.takeIf { it in 0..10_000_000 } ?: return false
        return runCatching { saveSettings(settings.copy(qdayHeight = h)) }.isSuccess
    }

    // ---- Network and server

    private val switchLock = kotlinx.coroutines.sync.Mutex()
    /** Held by each receipt operation, and by a switch while it changes networks. */
    private val opsLock = kotlinx.coroutines.sync.Mutex()
    private var switching = false

    /**
     * The network asked for last. One switch runs at a time and takes the latest request each time round; a request
     * made while a switch runs only updates this, so taps never queue up work for networks no longer wanted.
     */
    private var wantedNetwork: BitcoinNetwork? = null

    /**
     * No refresh starts during a switch, and no receipt operation (adding, committing, passing on, backups, verifying)
     * is under way when the network changes: a refresh still running belongs to the old network and finishes there
     * first, and an operation started there finishes there first, so none of their answers or receipts cross over.
     * If the old network's receipts can't be saved, the switch stops and the app stays on that network.
     */
    suspend fun switchNetwork(next: BitcoinNetwork) {
        wantedNetwork = next
        if (switchLock.isLocked) return
        switchLock.withLock {
            while (true) {
                val target = wantedNetwork ?: break
                if (target == network) break
                switching = true
                try {
                    refreshJob?.join()
                    opsLock.withLock { if (wantedNetwork == target) switchTo(target) }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e
                } catch (e: Exception) {
                    // Nothing changed: the app stays on this network, and Coins shows a failed save.
                    wantedNetwork = null
                } finally { switching = false }
            }
            wantedNetwork = null
        }
        refresh()
    }

    /** The old network is saved and the new one's settings written before the model changes, so a failed write
     *  leaves the old network and its coins together. */
    private fun switchTo(next: BitcoinNetwork) {
        if (!receiptsUnavailable) persist()
        val nextSettings = settings.copy(network = next)
        if (!demo) store.save(nextSettings)
        coins = if (demo) emptyList() else loadCoinsOf(next)
        settings = nextSettings
        tipHeight = null
    }

    var chainServerText: String
        get() = settings.chainServers[network.name] ?: ""
        set(value) {
            settings = settings.copy(chainServers = settings.chainServers + (network.name to value.trim()))
            if (!demo) store.save(settings)
        }

    // ---- Q-Proof key

    suspend fun draftKey(): Pair<String, List<String>> { val s = randomHex(32); return s to engine.seedWords(s) }
    suspend fun wordsToCheck(): List<Int> = engine.wordsToCheck(randomHex(64))
    suspend fun adoptKey(seedHex: String) {
        val id = if (demo) engine.identity(seedHex) else ownKey(engine.identity(seedHex))
        // Saved and shown together: once the key is written, the screen can't be left showing first run.
        withContext(kotlinx.coroutines.NonCancellable) {
            if (!demo) { withContext(Dispatchers.IO) { vault.save(seedHex) }; keyStored = true }
            identity = id
        }
    }
    suspend fun restoreKey(words: String) = adoptKey(engine.wordsToSeed(words))
    suspend fun keyWords(): List<String> = engine.seedWords(seed())

    // ---- Adding coins

    data class Candidate(val txid: String, val output: TxOutput, val txHex: String, val confirmedHeight: Int?, val alreadyAdded: Boolean) {
        val id get() = "$txid:${output.vout}"
    }

    /** A transaction id, txid:vout, an address or a bitcoin: link. Other address types come back too, to explain why not. */
    suspend fun lookUp(raw: String): List<Candidate> {
        var input = raw.trim()
        if (input.lowercase().startsWith("bitcoin:")) input = input.drop(8)
        input = input.substringBefore("?")
        var only: Int? = null
        input.substringAfterLast(":", "").toIntOrNull()?.let { only = it; input = input.substringBeforeLast(":") }

        if (Regex("^[0-9a-fA-F]{64}$").matches(input)) {
            return candidates(input.lowercase()) { only == null || it.vout == only }
        }
        val lower = input.lowercase()
        val address = if (lower.startsWith("bc1") || lower.startsWith("tb1")) lower else input
        val wanted = network.committableLabel
        if (network.committablePrefixes.none { address.startsWith(it) }) {
            val otherIsTest = when {
                (BitcoinNetwork.mainnet.committablePrefixes + "bc1").any { address.startsWith(it) } -> false
                (BitcoinNetwork.signet.committablePrefixes + "tb1").any { address.startsWith(it) } -> true
                else -> null
            }
            if (otherIsTest != null && otherIsTest != network.isTest) {
                throw AppError("This is a ${if (otherIsTest) "test network" else "main network"} address, and Q-Proof is on ${network.title}. Switch networks in Key.")
            }
            if (address.startsWith(network.hrp + "p")) throw AppError("Taproot addresses can't be committed yet. Addresses starting $wanted work today.")
            throw AppError("Paste a transaction ID or an address starting $wanted. Those single-key coins can be committed today.")
        }
        // One request for the unspent outputs, then each transaction once (its bytes are what the engine checks).
        val unspent = chain.utxos(address)
        val found = mutableListOf<Candidate>()
        for ((txid, outs) in unspent.groupBy { it.txid }) {
            val vouts = outs.map { it.vout }.toSet()
            val hex = chain.txHex(txid)
            val info = engine.inspectTx(hex, network)
            if (info.txid != txid) throw AppError("The chain server sent a different transaction.")
            val first = outs.first()
            info.outputs.filter { it.vout in vouts && it.address == address }.forEach { out ->
                found += Candidate(txid, out, hex, if (first.confirmed) first.blockHeight else null, coins.any { it.txid == txid && it.vout == out.vout })
            }
        }
        if (found.isEmpty()) throw AppError("No unspent coins at this address on ${network.title}.")
        return found
    }

    private suspend fun candidates(txid: String, matching: (TxOutput) -> Boolean): List<Candidate> {
        val hex = chain.txHex(txid)
        val info = engine.inspectTx(hex, network)
        if (info.txid != txid) throw AppError("The chain server sent a different transaction.")
        val st = chain.status(txid)
        return info.outputs.filter { it.valueSats > 0 && matching(it) }.map { out ->
            Candidate(txid, out, hex, if (st.confirmed) st.blockHeight else null, coins.any { it.txid == txid && it.vout == out.vout })
        }
    }

    suspend fun add(c: Candidate): Coin? { return opsLock.withLock {
            requireReceipts()
            val address = c.output.address ?: return null
            if (!c.output.canCommit || c.alreadyAdded) return null
            val exposed = if (demo) false else (catching { chain.addressExposed(address) } ?: false)
            val coin = Coin(c.txid, c.output.vout, address, c.output.valueSats, c.txHex, c.confirmedHeight, exposed)
            coins = listOf(coin) + coins
            persist()
            return coin
    } }

    fun remove(coin: Coin) { if (receiptsUnavailable) return; coins = coins.filter { it.id != coin.id }; persist() }
    fun coin(id: String) = coins.firstOrNull { it.id == id }
    private fun update(id: String, change: (Coin) -> Coin) { coins = coins.map { if (it.id == id) change(it) else it }; persist() }

    // ---- Committing

    suspend fun prepare(coin: Coin): Prepared {
        if (identity == null) throw AppError("Create your Q-Proof key first.")
        if (coin.fundingHeight == null) throw AppError("Wait for this coin's first confirmation.")
        return engine.prepare(coin.txHex, coin.vout, network, seed(), issuedNow())
    }

    suspend fun finish(coin: Coin, prepared: Prepared, signature: String) { opsLock.withLock {
            requireReceipts()
            val done = engine.finish(prepared, signature.trim(), seed())
            // A new receipt starts with no timestamp and no verdict of its own.
            update(coin.id) {
                if (it.digest != done.digest) it.copy(receipt = done.receipt, digest = done.digest, stamp = null, anchorCheck = null, checkedHeight = null)
                else it.copy(receipt = done.receipt, digest = done.digest)
            }
            // The flow says "Receipt saved" only when this coin holds it, saved.
            if (this.coin(coin.id)?.digest != done.digest) throw AppError(RECEIPTS_NOT_SAVED)
    } }

    /**
     * Stamping runs in the model's own scope, so leaving the signing screen doesn't cancel it.
     * If no calendar answers, the stamp goes out at the next refresh, as before.
     */
    fun launchStamp(id: String) = viewModelScope.launch {
        try { stamp(id) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { /* retried at refresh */ }
    }

    /** One submission per receipt at a time, and its result kept only if that receipt is unchanged. */
    private val stamping = mutableSetOf<String>()

    suspend fun stamp(id: String) {
        if (demo) return
        val digest = coin(id)?.digest ?: return
        if (!stamping.add(digest)) return
        try {
            val state = Timestamper(engine).start(digest)
            update(id) { if (it.digest == digest && it.stamp == null) it.copy(stamp = state) else it }
        } finally { stamping.remove(digest) }
    }

    private suspend fun anchored(coin: Coin): JsonObject? {
        val r = coin.receipt ?: return null
        val proof = coin.stamp?.proof ?: return r
        return engine.attachAnchor(r, proof, coin.stamp?.anchoredHeight)
    }

    // ---- Keeping up with the chain

    /**
     * The refresh runs in the model's own scope, so a caller that goes away (a pull-to-refresh, a screen closing, the
     * app leaving the foreground) stops waiting for it without cutting it short. A check cut short withdraws
     * Protected, so refreshes always finish.
     */
    suspend fun refresh() {
        // After a failed start there is no engine to check with; during a network switch the switch refreshes.
        if (refreshing || demo || startError != null || switching || receiptsUnavailable) return
        refreshing = true
        val job = viewModelScope.launch { refreshAll() }
        refreshJob = job
        job.join()
    }

    private var refreshJob: Job? = null

    private suspend fun refreshAll() {
        try { try { kotlinx.coroutines.withContext(RefreshPass()) {
            tipHeight = catching { chain.tipHeight() }
            for (c in coins) {
                if (c.fundingHeight == null) catching { chain.status(c.txid) }?.let { s ->
                    if (s.confirmed) update(c.id) { it.copy(fundingHeight = s.blockHeight) }
                }
                if (c.receipt != null && c.spentBy == null) catching { chain.outspend(c.txid, c.vout) }?.let { s ->
                    if (s.spent) update(c.id) { it.copy(spentBy = s.txid) }
                }
                if (c.receipt != null && c.stamp == null) {
                    try { stamp(c.id) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { }
                }
                else if (c.stamp != null && c.stamp.anchoredHeight == null) {
                    val next = Timestamper(engine).upgrade(c.stamp)
                    // Kept only if the receipt and its stamp are still the ones this upgrade started from.
                    update(c.id) { if (it.digest == c.digest && it.stamp?.proof == c.stamp.proof) it.copy(stamp = next) else it }
                }
                coin(c.id)?.let { check(it) }
            }
        } } catch (e: kotlinx.coroutines.CancellationException) { throw e
        } catch (_: AppError) {
            // A coin file that couldn't be written ends this refresh; the next one tries again.
        } } finally { refreshing = false }
    }

    /**
     * The core's check: on signet and testnet4 against the main network's block roots (public calendars attest
     * there); on the main network against headers it validates from the checkpoint. Every result is asked again on
     * each refresh, "confirmed" included: after a reorg the block may be gone, and the coin then
     * falls back from Protected.
     */
    /** Every other receipt this phone holds for an output: a rival among them can supersede. */
    /** Each with its timestamp attached, so a rival's earlier timestamp is seen. */
    private suspend fun receiptsHeld(txid: String, vout: Int, except: String? = null): List<JsonObject> =
        // If any of them can't be assembled, or this network's receipts couldn't be read, this throws: the check fails closed.
        if (receiptsUnavailable) throw AppError(RECEIPTS_NOT_READ) else coins.filter { it.txid == txid && it.vout == vout && it.id != except }.mapNotNull { anchored(it) }

    private suspend fun check(coin: Coin) {
        val heights = coin.stamp?.heights.orEmpty()
        if (heights.isEmpty()) {
            update(coin.id) { if (it.anchorCheck == "confirmed") it.copy(anchorCheck = "unchecked") else it }
            return
        }
        // A check that can't be completed withdraws an earlier Protected ("unchecked") rather than
        // leaving it up; Protected shows only while the latest check succeeded.
        // A check cut short by cancellation also withdraws Protected, so it never shows stale.
        val ok = try { catching {
            val receipt = anchored(coin)!!
            val data = chain.chainData(listOf(coin.txid), heights, mapOf(coin.txid to coin.txHex))
            val view = engine.checkReceipt(receipt, coin.txHex, data, receiptsHeld(coin.txid, coin.vout, coin.id))
            if (!view.ok) error("check failed")
            // The result is recorded only for the receipt it was computed for.
            update(coin.id) { if (it.receipt == coin.receipt) it.copy(anchorCheck = view.anchor, checkedHeight = view.anchorHeight) else it }
        } != null } catch (e: kotlinx.coroutines.CancellationException) {
            update(coin.id) { if (it.anchorCheck == "confirmed") it.copy(anchorCheck = "unchecked") else it }
            throw e
        }
        if (!ok) update(coin.id) { if (it.anchorCheck == "confirmed") it.copy(anchorCheck = "unchecked") else it }
    }

    // ---- Passing on

    data class Spend(val txHex: String, val info: TxInfo)
    data class Handover(val text: String, val qrParts: List<String>)

    suspend fun spend(coin: Coin): Spend { return opsLock.withLock {
            val txid = coin.spentBy ?: throw AppError("This coin hasn't been spent.")
            val hex = chain.txHex(txid)
            val info = engine.inspectTx(hex, network)
            // The payment shown and passed on is the one that spent this coin, whatever the chain server sent.
            if (info.txid != txid || info.inputs.none { "${it.txid}:${it.vout}" == coin.id }) throw AppError(SPEND_MISMATCH)
            return Spend(hex, info)
    } }

    /**
     * Shares again the custody proof already handed over for this spend, and nothing else: it never signs. Null when
     * there is no single stored proof held by every coin this payment spent, including this one; then the proof is
     * passed on afresh through the usual marking step.
     */
    suspend fun resend(coin: Coin, spend: Spend): Handover? { return opsLock.withLock {
            val spentHere = spend.info.inputs.map { "${it.txid}:${it.vout}" }.toSet()
            val held = coins.filter { it.receipt != null && it.id in spentHere }
            if (held.none { it.id == coin.id }) return null
            val reuse = held.map { it.custodyBundle }.toSet().singleOrNull() ?: return null
            val storedBundle = try { json.parseToJsonElement(reuse).jsonObject } catch (e: Exception) { return null }
            val anchoredHeld = held.map { it.copy(receipt = anchored(it)) }
            val known = anchoredHeld.flatMap { receiptsHeld(it.txid, it.vout, it.id) }
            val data = chain.chainData(listOf(spend.info.txid), engine.bundleAnchorHeights(storedBundle), mapOf(spend.info.txid to spend.txHex))
            val again = try { engine.releaseStored(storedBundle, spend.info.txid, data, seed(), known) } catch (e: Exception) { throw AppError(refusal(e)) }
            val text = again.toString()
            return Handover(text, engine.toQrParts(text))
    } }

    /** A rival receipt is said plainly; any other refusal means the payment is not yet in a block. */
    private fun refusal(e: Exception) =
        if (e.message?.contains("another receipt") == true) "This phone holds another receipt for a coin in this payment, naming another shadow key, so this proof is not passed on."
        else "Pass on the proof after the payment is confirmed in a block."

    suspend fun passOn(coin: Coin, spend: Spend, recipients: Map<Int, String>): Handover { return opsLock.withLock {
            val spentHere = spend.info.inputs.map { "${it.txid}:${it.vout}" }.toSet()
            val held = coins.filter { it.receipt != null && it.id in spentHere }.map { it.copy(receipt = anchored(it)) }
            if (held.none { it.id == coin.id }) throw AppError(SPEND_MISMATCH)
            // Every other receipt this phone holds for these coins goes with each release, which refuses on a rival.
            val known = held.flatMap { receiptsHeld(it.txid, it.vout, it.id) }
            // A proof already handed over for this spend is handed over again, never signed anew.
            // Only if every coin being passed on holds that same proof, the proof is for this very spend,
            // and the spend is again in a block on this phone's headers (the same gate as the first release).
            val stored = held.map { it.custodyBundle }.toSet()
            val reuse = stored.singleOrNull()
            if (reuse != null && held.isNotEmpty()) {
                val storedBundle = json.parseToJsonElement(reuse).jsonObject
                val data = chain.chainData(listOf(spend.info.txid), engine.bundleAnchorHeights(storedBundle), mapOf(spend.info.txid to spend.txHex))
                val again = try {
                    engine.releaseStored(storedBundle, spend.info.txid, data, seed(), known)
                } catch (e: Exception) {
                    throw AppError(refusal(e))
                }
                val text = again.toString()
                return Handover(text, engine.toQrParts(text))
            }
            val signed = engine.signSpend(spend.txHex, seed(), network, held, recipients, issuedNow())
            // Released only once the payment is in a block: before that, the receipts would reveal coins' public keys.
            val data = chain.chainData(listOf(spend.info.txid), engine.bundleAnchorHeights(signed.signed), mapOf(spend.info.txid to spend.txHex))
            val bundle = try { engine.releaseBundle(signed, data, seed(), known) } catch (e: Exception) {
                throw AppError(refusal(e))
            }
            val text = bundle.toString()
            val parts = engine.toQrParts(text)
            held.forEach { h -> update(h.id) { it.copy(custodyShared = true, custodyBundle = text) } }
            return Handover(text, parts)
    } }

    suspend fun exportReceipt(coin: Coin): String { return opsLock.withLock {
            val spendTxid = coin.spentBy ?: throw AppError("Receipts stay on this phone until the coin is spent.")
            // The spend must be proven in a block, not just reported by the chain server.
            val data = chain.chainData(listOf(spendTxid), emptyList())
            if (!engine.spendProven(coin.txid, coin.vout, spendTxid, data)) throw AppError("Receipts stay on this phone until the spend is confirmed in a block.")
            val receipt = anchored(coin) ?: throw AppError("This coin has no receipt.")
            // The receipt released is the one for the coin whose spend was just proven.
            val claim = receipt["claim"]?.jsonObject
            if (claim?.get("txid")?.jsonPrimitive?.contentOrNull != coin.txid || claim["vout"]?.jsonPrimitive?.int != coin.vout)
                throw AppError("This receipt is for another coin.")
            return receipt.toString()
    } }

    // ---- Backup (the companion's QPROOF-BACKUP-1 format)

    private val backupItem = "qproof-companion-coins"

    suspend fun backupText(): String { return opsLock.withLock {
            requireReceipts()
            val items = mapOf(backupItem to json.encodeToString(ListSerializer(Coin.serializer()), coins))
            return engine.backupSeal(seed(), network, items, randomHex(24))
    } }

    suspend fun restoreBackup(text: String): Int { return opsLock.withLock {
            requireReceipts()
            val items = engine.backupOpen(text, seed(), network)
            val restored = json.decodeFromString(ListSerializer(Coin.serializer()), items[backupItem] ?: return 0)
            val new = restored.filter { r -> coins.none { it.id == r.id } }
            coins = coins + new
            persist()
            return new.size
    } }

    // ---- Verifying what others send

    sealed class Verdict {
        data class Receipt(val claim: ClaimView, val view: ReceiptView) : Verdict()
        data class Custody(val txid: String, val check: BundleCheck, val vout: Int, val toMe: Boolean) : Verdict()
        val isGood get() = when (this) {
            is Receipt -> view.ok && view.anchor == "confirmed"
            is Custody -> check.report.verdict == "standing" || check.report.verdict == "partial"
        }
    }

    suspend fun verify(input: String): Verdict { return opsLock.withLock {
            requireReceipts()
            var text = input.trim()
            if (text.startsWith("QP1/")) text = engine.fromQrParts(text.lines().map { it.trim() }.filter { it.isNotEmpty() })
            val obj = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
                ?: throw AppError("This isn't a Q-Proof receipt or custody proof.")
            fun sameNetwork(name: String) {
                if (name != network.name) {
                    val title = runCatching { BitcoinNetwork.valueOf(name).title }.getOrDefault(name)
                    throw AppError("This is for $title, and Q-Proof is on ${network.title}. Switch networks in Key.")
                }
            }
            ClaimView.of(obj)?.let { claim ->
                sameNetwork(claim.network)
                val data = chain.chainData(listOf(claim.txid), engine.anchorHeights(listOf(obj)))
                val hex = data.txs[claim.txid]?.hex ?: throw AppError("Bitcoin doesn't know this coin's transaction.")
                return Verdict.Receipt(claim, engine.checkReceipt(obj, hex, data, receiptsHeld(claim.txid, claim.vout)))
            }
            val transfer = obj["link"]?.jsonObject?.get("transfer")?.jsonObject ?: throw AppError("This isn't a Q-Proof receipt or custody proof.")
            sameNetwork(transfer["network"]!!.jsonPrimitive.content)
            val outputs = transfer["outputs"]!!.jsonArray.map { it.jsonObject }
            fun recipient(o: JsonObject) = o["recipient_key_id"]?.jsonPrimitive?.contentOrNull
            // "to me" needs both the grant to this key and an output this app holds as a coin.
            val txidHere = transfer["txid"]!!.jsonPrimitive.content
            val mine = outputs.firstOrNull { o ->
                recipient(o) != null && recipient(o) == identity?.keyId && coins.any { it.id == "$txidHere:${o["vout"]!!.jsonPrimitive.int}" }
            }
            val target = mine ?: outputs.firstOrNull { recipient(it) != null } ?: outputs.firstOrNull()
                ?: throw AppError("This custody proof names no outputs.")
            val vout = target["vout"]!!.jsonPrimitive.int
            val receipts = obj["predecessors"]?.jsonArray.orEmpty().mapNotNull { (it as? JsonObject)?.get("receipt") as? JsonObject }
            val data = chain.chainData(engine.bundleTxids(obj), engine.anchorHeights(receipts))
            val check = if (mine != null) engine.checkBundle(obj, vout, data, identity?.keyId, txidHere, listOf("$txidHere:$vout"))
                else engine.checkBundle(obj, vout, data, null)
            return Verdict.Custody(transfer["txid"]!!.jsonPrimitive.content, check, vout, mine != null)
    } }

    override fun onCleared() { engine.close() }
}

const val SPEND_MISMATCH = "The chain server returned a different payment for this coin, so nothing was shared."
const val OTHER_KEY = "These key words are for a different Q-Proof key from the receipts on this phone, so nothing was changed."
