package app.qproof.companion.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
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
private fun TabTitle(title: String) = Text(title, fontSize = 34.sp, fontWeight = FontWeight.Bold)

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

/** The Q-Proof key: the code people send protection to, the backup, the network and the chain server. */
@Composable
fun KeyScreen(model: AppModel, contentPadding: PaddingValues) {
    var words by remember { mutableStateOf<List<String>?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val restore = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            try {
                val text = context.contentResolver.openInputStream(uri)!!.bufferedReader().use { it.readText() }
                val n = model.restoreBackup(text)
                message = if (n == 0) "Nothing new in that backup." else "Restored $n coin${if (n == 1) "" else "s"}."
            } catch (e: Exception) { error = e.message }
        }
    }

    fun reveal() {
        authenticate(context, model, "Show your Q-Proof key words", onError = { error = it }) {
            scope.launch { try { words = model.keyWords() } catch (e: Exception) { error = e.message } }
        }
    }
    var wordsSheet by remember { mutableStateOf<WordsPurpose?>(null) }
    var qdayText by remember { mutableStateOf(model.settings.qdayHeight?.toString() ?: "") }

    GlowScreen {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
            .padding(start = 20.dp, end = 20.dp, top = contentPadding.calculateTopPadding() + 12.dp, bottom = contentPadding.calculateBottomPadding() + 24.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            TabTitle("Key")
            model.identity?.let { id ->
                GlassCard(glow = true) {
                    Text("Your key code", fontWeight = FontWeight.SemiBold)
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QRCode(id.keyId) }
                    Text(id.keyId.middle(12), style = QP.mono(13), color = QP.secondary, modifier = Modifier.align(Alignment.CenterHorizontally))
                    Text("Someone passing protection on to you needs this code. It's safe to share.", color = QP.tertiary, fontSize = 13.sp)
                    QPButton("Share key code", icon = Icons.Filled.IosShare, prominent = false) { shareText(context, "My Q-Proof key code", id.keyId) }
                }
            }
            GlassCard {
                Text("Network", fontWeight = FontWeight.SemiBold)
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    BitcoinNetwork.entries.forEachIndexed { i, n ->
                        SegmentedButton(selected = model.network == n, onClick = { scope.launch { model.switchNetwork(n) } },
                            shape = SegmentedButtonDefaults.itemShape(i, BitcoinNetwork.entries.size)) { Text(n.title, fontSize = 12.sp, maxLines = 1) }
                    }
                }
                Text(if (model.network.isTest) "Test coins are free, so a mistake costs nothing. Each network keeps its own coins."
                     else "Real bitcoin. The app checks main-network timestamps against block headers it verifies itself.",
                    color = if (model.network.isTest) QP.tertiary else QP.amber, fontSize = 13.sp)
            }
            GlassCard {
                Text("Backup", fontWeight = FontWeight.SemiBold)
                Text("Receipts live only on this phone. A backup holds this network's coins, encrypted with your key, so your 24 key words open it on a new phone.", color = QP.secondary, fontSize = 14.sp)
                QPButton("Make backup", icon = Icons.Filled.Save) {
                    try { shareText(context, "Q-Proof backup (${model.network.title})", model.backupText()) } catch (e: Exception) { error = e.message }
                }
                QPButton("Open a backup", icon = Icons.Filled.Download, prominent = false) { restore.launch(arrayOf("*/*")) }
            }
            GlassCard {
                Text("Key words", fontWeight = FontWeight.SemiBold)
                val w = words
                if (w != null) {
                    Text(w.withIndex().joinToString("   ") { "${it.index + 1}. ${it.value}" }, style = QP.mono(14))
                    QPButton("Hide", prominent = false) { words = null }
                } else QPButton("Show key words", icon = Icons.Filled.Fingerprint, prominent = false) {
                    if (model.demo) words = model.keyWords() else reveal()
                }
            }
            GlassCard {
                Text("Where your key is kept", fontWeight = FontWeight.SemiBold)
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    SegmentedButton(selected = model.keyOnPhone, shape = SegmentedButtonDefaults.itemShape(0, 2), onClick = {
                        if (!model.keyOnPhone) scope.launch { try { model.keepKeyOnPhone() } catch (e: Exception) { error = e.message } }
                    }) { Text("On this phone", fontSize = 12.sp, maxLines = 1) }
                    SegmentedButton(selected = !model.keyOnPhone, shape = SegmentedButtonDefaults.itemShape(1, 2), onClick = {
                        if (model.keyOnPhone) wordsSheet = WordsPurpose.WordsOnly
                    }) { Text("In my key words", fontSize = 12.sp, maxLines = 1) }
                }
                when {
                    model.keyOnPhone -> Text("Your key stays on this phone, sealed by the Android Keystore, so signing needs nothing more. Choose key words to keep it off the phone: you'll type the 24 words each time you sign.", color = QP.tertiary, fontSize = 13.sp)
                    model.wordsEntered -> {
                        Text("Your key words are in use until Q-Proof goes to the background. Choose \"On this phone\" to keep the key here again.", color = QP.tertiary, fontSize = 13.sp)
                        QPButton("Forget the words now", prominent = false) { model.forgetWords() }
                    }
                    else -> {
                        Text("Your key isn't kept on this phone. Enter your 24 key words to sign, make a backup or pass coins on.", color = QP.tertiary, fontSize = 13.sp)
                        QPButton("Enter key words", icon = Icons.Filled.Key) { wordsSheet = WordsPurpose.Enter }
                    }
                }
            }
            GlassCard {
                Text("Q-Day", fontWeight = FontWeight.SemiBold)
                OutlinedTextField(qdayText, { qdayText = it; model.setQday(it) }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text("Block height (optional)", style = QP.mono(13)) }, textStyle = QP.mono(13),
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Number),
                    shape = RoundedCornerShape(16.dp), colors = fieldColors())
                Text(model.settings.qdayHeight?.let { "Commitments timestamped after block $it don't count, and on the main network neither do coins funded after it." }
                    ?: "Set the block height after which you no longer trust Bitcoin signatures. Until then, Q-Proof checks as of the newest block.",
                    color = QP.tertiary, fontSize = 13.sp)
            }
            GlassCard {
                Text("Lock", fontWeight = FontWeight.SemiBold)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Ask for your fingerprint, face or screen lock when Q-Proof opens", Modifier.weight(1f), fontSize = 14.sp)
                    Switch(model.settings.lockOnOpen, { on ->
                        authenticate(context, model, if (on) "Lock Q-Proof when it opens" else "Stop locking Q-Proof", onError = { error = it }) {
                            try { model.setLockOnOpen(on) } catch (e: Exception) { error = e.message }
                        }
                    })
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Keep the keys that guard your key and receipts in StrongBox, when this phone has it", Modifier.weight(1f), fontSize = 14.sp)
                    Switch(model.settings.strongBox, { on -> scope.launch { try { model.setStrongBox(on) } catch (e: Exception) { error = e.message } } })
                }
            }
            GlassCard {
                Text("Chain server", fontWeight = FontWeight.SemiBold)
                var text by remember(model.network) { mutableStateOf(model.chainServerText) }
                OutlinedTextField(text, { text = it; model.chainServerText = it }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text(model.network.defaultServer, style = QP.mono(13)) }, textStyle = QP.mono(13),
                    shape = RoundedCornerShape(16.dp), colors = fieldColors())
                Text("Where Q-Proof reads transactions. A public server learns which addresses you look up; use your own for privacy.", color = QP.tertiary, fontSize = 13.sp)
            }
            message?.let { Notice(NoticeKind.Info, it) }
            error?.let { Notice(NoticeKind.Error, it) }
        }
    }
    wordsSheet?.let { purpose ->
        WordsDialog(purpose, onDismiss = { wordsSheet = null }) { words ->
            when (purpose) {
                WordsPurpose.Enter -> model.enterWords(words)
                WordsPurpose.WordsOnly -> model.keepKeyInWordsOnly(words)
            }
            wordsSheet = null
        }
    }
}

enum class WordsPurpose { Enter, WordsOnly }

/** The 24 key words, typed in: to use the key this session, or to stop keeping it on the phone. */
@Composable
fun WordsDialog(purpose: WordsPurpose, onDismiss: () -> Unit, action: suspend (String) -> Unit) {
    var words by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (purpose == WordsPurpose.Enter) "Enter your key words" else "Keep your key in your words") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (purpose == WordsPurpose.WordsOnly) Text("Your key will be removed from this phone. Without your 24 words, no one can sign for your coins, including you.", color = QP.amber, fontSize = 13.sp)
                OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth().heightIn(min = 140.dp), textStyle = QP.mono(14),
                    placeholder = { Text("Your 24 key words, separated by spaces") }, shape = RoundedCornerShape(16.dp), colors = fieldColors(),
                    keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(autoCorrectEnabled = false))
                error?.let { Text(it, color = QP.danger, fontSize = 13.sp) }
            }
        },
        confirmButton = {
            TextButton({ scope.launch { try { action(words) } catch (e: Exception) { error = e.message } } }) {
                Text(if (purpose == WordsPurpose.Enter) "Use these words" else "Remove the key from this phone")
            }
        },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } },
    )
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
    fun ask() = authenticate(context, model, "Open Q-Proof") { model.unlocked() }
    // Asks once, when the app is in front; after a cancel, the Unlock button asks again.
    var asked by remember { mutableStateOf(false) }
    androidx.lifecycle.compose.LifecycleEventEffect(androidx.lifecycle.Lifecycle.Event.ON_RESUME) { if (!asked) { asked = true; ask() } }
    GlowScreen {
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Filled.Lock, contentDescription = null, tint = QP.green, modifier = Modifier.size(44.dp))
            Text("Q-Proof is locked", fontSize = 22.sp, fontWeight = FontWeight.Bold)
            QPButton("Unlock", icon = Icons.Filled.Fingerprint) { ask() }
        }
    }
}
