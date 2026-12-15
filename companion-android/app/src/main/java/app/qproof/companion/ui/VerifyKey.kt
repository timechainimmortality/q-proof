package app.qproof.companion.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.IosShare
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Download
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import app.qproof.companion.AppModel
import app.qproof.companion.BitcoinNetwork
import app.qproof.companion.ReceiptView
import app.qproof.companion.middle
import app.qproof.companion.sats
import kotlinx.coroutines.launch

@Composable
internal fun TabTitle(title: String) = Text(title, fontSize = 34.sp, fontWeight = FontWeight.Bold)

/** Check a receipt or custody proof someone sent: a file, pasted JSON, or pasted QR parts (QP1/…). */
@Composable
fun VerifyScreen(model: AppModel, contentPadding: PaddingValues) {
    var verdict by remember { mutableStateOf<AppModel.Verdict?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var working by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    suspend fun verifyText(text: String) {
        error = null; working = true
        try { verdict = model.verify(text) } catch (e: Exception) { verdict = null; error = e.message } finally { working = false }
    }
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            val text = runCatching { context.contentResolver.openInputStream(uri)!!.bufferedReader().use { it.readText() } }.getOrNull()
            if (text == null) error = "That file couldn't be read." else verifyText(text)
        }
    }

    GlowScreen(if (verdict?.isGood == true) 1.5f else 0.8f) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, top = contentPadding.calculateTopPadding() + 12.dp, bottom = contentPadding.calculateBottomPadding() + 24.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            TabTitle("Verify")
            Text("Check a receipt or custody proof someone sent you: a file, the JSON, or the QR parts (QP1/…). Q-Proof checks it with the same code as the explorer, on ${model.network.title}.", color = QP.secondary)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                QPButton("Open file", Modifier.weight(1f), Icons.Filled.Description, prominent = false) { open.launch(arrayOf("*/*")) }
                QPButton("Paste", Modifier.weight(1f), Icons.Filled.ContentPaste, prominent = false) { verifyText(clipboard.getText()?.text.orEmpty()) }
            }
            if (working) Spinner()
            error?.let { Notice(NoticeKind.Error, it) }
            when (val v = verdict) {
                is AppModel.Verdict.Receipt -> GlassCard(glow = v.isGood) {
                    Text(receiptTitle(v.view), color = if (v.view.ok) QP.green else QP.danger, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    v.view.reason?.let { Text(it, color = QP.secondary) }
                    DetailRow("Amount", v.claim.valueSats.sats)
                    DetailRow("Coin", "${v.claim.txid.middle(8)}:${v.claim.vout}", mono = true)
                    DetailRow("Network", runCatching { BitcoinNetwork.valueOf(v.claim.network).title }.getOrDefault(v.claim.network))
                    DetailRow("Timestamp", when (v.view.anchor) {
                        "confirmed" -> v.view.anchorHeight?.let { "Block $it, checked" } ?: "Checked"
                        "pending" -> "Waiting for a block"
                        "unchecked" -> "Attached, not checked"
                        else -> "None attached"
                    })
                    if (v.view.anchor == "unchecked") Text("Q-Proof hasn't verified this timestamp yet. It may still need more blocks, or Q-Proof couldn't reach enough servers to check it. Open the receipt again in a few minutes.", color = QP.tertiary, fontSize = 13.sp)
                }
                is AppModel.Verdict.Custody -> GlassCard(glow = v.isGood) {
                    Text(when (v.check.report.verdict) { "standing" -> "Standing"; "partial" -> "Partly standing"; "signed" -> "Signed, not yet standing"; else -> "Doesn't check" },
                        color = if (v.check.report.verdict == "invalid") QP.danger else QP.green, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Text(v.check.text, color = QP.secondary)
                    DetailRow("Transaction", v.txid.middle(8), mono = true)
                    DetailRow("Output checked", "${v.vout + 1}${if (v.toMe) ", to you" else ""}")
                    v.check.report.output?.standingSats?.let { DetailRow("Standing", it.sats) }
                    v.check.report.output?.claimedQproofSats?.let { DetailRow("Claimed", it.sats) }
                    if (v.toMe && v.isGood) Notice(NoticeKind.Info, "This proof passes protection to your key.")
                }
                null -> {}
            }
        }
    }
}

private fun receiptTitle(v: ReceiptView) = when {
    !v.ok -> "Receipt doesn't check"
    v.anchor == "confirmed" -> "Receipt has standing"
    v.anchor == "pending" -> "Signed, timestamp not in a block yet"
    v.anchor == "unchecked" -> "Signed, timestamp not checked"
    else -> "Signed, no timestamp"
}

/** Fingerprint, face or the screen lock, with Q-Proof's own prompt. */
fun authenticate(context: android.content.Context, model: AppModel, title: String, onError: (String) -> Unit = {}, onOk: () -> Unit) {
    val activity = context as? FragmentActivity ?: return
    model.promptOpen = true
    val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(context), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { model.promptOpen = false; onOk() }
        override fun onAuthenticationError(code: Int, msg: CharSequence) {
            model.promptOpen = false
            if (code != BiometricPrompt.ERROR_USER_CANCELED && code != BiometricPrompt.ERROR_NEGATIVE_BUTTON) onError(msg.toString())
        }
    })
    prompt.authenticate(BiometricPrompt.PromptInfo.Builder().setTitle(title)
        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build())
}

/** Covers the app until the fingerprint, face or screen lock opens it (only when the user turned the lock on). */
@Composable
fun LockScreen(model: AppModel) {
    val context = LocalContext.current
    var method by remember { mutableStateOf(lockMethod(context)) }
    var error by remember { mutableStateOf<String?>(null) }
    fun ask() { error = null; authenticate(context, model, "Open Q-Proof", onError = { error = it }) { model.unlocked() } }
    // Asks once, when the app is in front; after a cancel, the Unlock button asks again.
    var asked by remember { mutableStateOf(false) }
    androidx.lifecycle.compose.LifecycleEventEffect(androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
        method = lockMethod(context)
        if (!asked && method.available) { asked = true; ask() }
    }
    GlowScreen {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally) {
            LockBadge()
            Text("Q-Proof is locked", fontSize = 24.sp, fontWeight = FontWeight.Bold)
            if (method.available) {
                Text("Your coins and receipts are hidden until you unlock.", color = QP.secondary, fontSize = 15.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                error?.let { Notice(NoticeKind.Error, it) }
                QPButton("Unlock with ${method.name}", icon = if (method.biometric) Icons.Filled.Fingerprint else Icons.Filled.Lock, modifier = Modifier.widthIn(max = 320.dp)) { ask() }
            } else {
                // The screen lock was removed after Q-Proof's lock was turned on. Android can't ask for it any more, and
                // removing it took the old PIN, so the person here knew it: let them in rather than lock them out for good.
                Notice(NoticeKind.Warning, "This phone no longer has a screen lock, so Q-Proof can't ask for it. Set a PIN, pattern or password to keep the lock, or open Q-Proof without it.")
                QPButton("Set a screen lock", icon = Icons.Filled.Lock, modifier = Modifier.widthIn(max = 320.dp)) {
                    context.startActivity(android.content.Intent(android.provider.Settings.ACTION_SECURITY_SETTINGS))
                }
                QPButton("Open without the lock", prominent = false, modifier = Modifier.widthIn(max = 320.dp)) {
                    model.openWithoutLock()
                }
            }
        }
    }
}
