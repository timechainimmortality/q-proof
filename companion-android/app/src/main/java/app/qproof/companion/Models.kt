package app.qproof.companion

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import java.text.NumberFormat

/** Which Bitcoin the app works on. Signet is the default while Q-Proof is tested: its coins are free. */
@Serializable
enum class BitcoinNetwork(val title: String, val p2wpkhPrefix: String, val hrp: String, val defaultServer: String) {
    signet("Signet", "tb1q", "tb1", "https://mempool.space/signet/api"),
    testnet4("Testnet4", "tb1q", "tb1", "https://mempool.space/testnet4/api"),
    mainnet("Main network", "bc1q", "bc1", "https://mempool.space/api");

    val isTest get() = this != mainnet
    /** Prefixes of the single-key address types that can be committed (P2SH only if it wraps one key). */
    val committablePrefixes get() = if (this == mainnet) listOf("bc1q", "1", "3") else listOf("tb1q", "m", "n", "2")
    /** The same, for people: "1, 3 or bc1q". */
    val committableLabel get() = if (this == mainnet) "1, 3 or bc1q" else "m, n, 2 or tb1q"
}

@Serializable data class Identity(@SerialName("public_key") val publicKey: String, @SerialName("key_id") val keyId: String)

@Serializable data class TxOutput(
    val vout: Int,
    @SerialName("value_sats") val valueSats: Long,
    val address: String? = null,
    val kind: String,
) { val canCommit get() = kind in setOf("p2wpkh", "p2pkh", "p2sh") }

@Serializable data class TxInput(val txid: String, val vout: Int)
@Serializable data class TxInfo(val txid: String, val inputs: List<TxInput>, val outputs: List<TxOutput>)

/** The companion's prepared commitment, passed back unchanged to `finish`. */
data class Prepared(val raw: JsonObject) {
    val line: String get() = raw["line"]!!.jsonPrimitive.content
    val note: String get() = raw["note"]!!.jsonPrimitive.content
    val address: String get() = raw["claim"]!!.jsonObject["address"]!!.jsonPrimitive.content
}

data class Finished(val receipt: JsonObject, val digest: String)
/** A signed custody link kept on this phone; Engine.releaseBundle hands it out once the payment is confirmed. */
data class Signed(val signed: JsonObject, val digest: String)

/** `anchor`: none, pending, confirmed (header-checked), or unchecked (main network, until headers are validated). */
@Serializable data class ReceiptView(
    val ok: Boolean,
    val reason: String? = null,
    @SerialName("key_id") val keyId: String? = null,
    @SerialName("value_sats") val valueSats: Long? = null,
    val anchor: String? = null,
    @SerialName("anchor_height") val anchorHeight: Int? = null,
)

@Serializable data class Pending(val uri: String, val msgHex: String)
@Serializable data class Upgrade(val proof: String, val changed: Boolean)

@Serializable data class BundleCheck(val report: Report, val text: String, val digest: String) {
    @Serializable data class Report(
        val verdict: String,
        val reason: String? = null,
        @SerialName("as_of_height") val asOfHeight: Int? = null,
        val output: Output? = null,
    )
    @Serializable data class Output(
        val vout: Int? = null,
        @SerialName("claimed_qproof_sats") val claimedQproofSats: Long? = null,
        @SerialName("standing_sats") val standingSats: Long? = null,
    )
}

/** Chain data for a check, fetched by Kotlin (see Chain.chainData): the engine does no networking. */
@Serializable data class ChainData(
    val network: String,
    val tip: Int,
    val roots: Map<String, String>,
    val txs: Map<String, Tx>,
    /** Test networks: the main network's tip and timestamp roots (public calendars attest there). */
    val anchor: Anchor? = null,
    /** Main network: every header above the engine's checkpoint, hex, in height order; the engine validates them. */
    val headers: List<String>? = null,
    /**
     * Main network, blocks before the checkpoint: runs of headers from each such block up to the next pinned block
     * (the engine's historyRange). The engine checks them against its pinned hashes (issue #2).
     */
    val history: List<HistoryRun>? = null,
    /** The user's Q-Day, a main-network height; the engine lowers its cutoff to it. Null: the tip is the cutoff. */
    val qday: Int? = null,
) {
    @Serializable data class HistoryRun(val start: Int, val headers: List<String>)
    @Serializable data class Anchor(val tip: Int, val roots: Map<String, String>)
    @Serializable data class Tx(val hex: String, val inclusion: Inclusion? = null)
    @Serializable data class Inclusion(val height: Int, val pos: Int, val branch: List<String>)
}

/** Where a coin's timestamp stands. The nonce is kept so later calendar replies merge into the same proof. */
@Serializable data class StampState(
    val nonceHex: String,
    val proof: String? = null,
    val calendarsAnswered: Int = 0,
    val heights: List<Int> = emptyList(),
    val lastChecked: Long? = null,
) { val anchoredHeight: Int? get() = heights.minOrNull() }

/** One output the user is protecting, from any wallet. The receipt is kept as the exact JSON the core made. */
@Serializable data class Coin(
    val txid: String,
    val vout: Int,
    val address: String,
    val valueSats: Long,
    val txHex: String,
    val fundingHeight: Int? = null,
    val addressExposed: Boolean = false,
    val receipt: JsonObject? = null,
    val digest: String? = null,
    val stamp: StampState? = null,
    val spentBy: String? = null,
    val custodyShared: Boolean = false,
    /** The bundle as first handed over for the spend, reused on later hand-overs (no second link). */
    val custodyBundle: String? = null,
    val addedAt: Long = System.currentTimeMillis(),
    val anchorCheck: String? = null,
    val checkedHeight: Int? = null,
) {
    val id get() = "$txid:$vout"

    sealed class Status(val title: String) {
        data object Unconfirmed : Status("Unconfirmed")
        data object ReadyToSign : Status("Ready to sign")
        data object Stamping : Status("Stamping")
        data class InBlock(val height: Int) : Status("In a block")
        data class Protected(val height: Int) : Status("Protected")
        data object Spent : Status("Spent · pass on")
        data object PassedOn : Status("Passed on")
    }

    /** The order of these checks is the order of the coin's life. Protected only once the core checked the anchor. */
    val status: Status get() {
        if (spentBy != null) return if (custodyShared) Status.PassedOn else Status.Spent
        if (receipt == null) return if (fundingHeight == null) Status.Unconfirmed else Status.ReadyToSign
        val h = checkedHeight ?: stamp?.anchoredHeight
        if (anchorCheck == "confirmed" && h != null) return Status.Protected(h)
        stamp?.anchoredHeight?.let { return Status.InBlock(it) }
        return Status.Stamping
    }
}

/** A receipt's claim fields the screens show. */
data class ClaimView(val network: String, val txid: String, val vout: Int, val valueSats: Long) {
    companion object {
        fun of(receipt: JsonObject): ClaimView? = runCatching {
            val c = receipt["claim"]!!.jsonObject
            ClaimView(c["network"]!!.jsonPrimitive.content, c["txid"]!!.jsonPrimitive.content,
                c["vout"]!!.jsonPrimitive.int, c["value_sats"]!!.jsonPrimitive.long)
        }.getOrNull()
    }
}

val Long.sats: String get() = NumberFormat.getIntegerInstance().format(this) + " sats"
val Int.block: String get() = this.toString()

fun String.middle(keep: Int = 8) = if (length <= keep * 2 + 1) this else take(keep) + "…" + takeLast(keep)
