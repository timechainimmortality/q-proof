package app.qproof.companion.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Draw
import androidx.compose.material.icons.filled.IosShare
import androidx.compose.material.icons.filled.QrCode
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.qproof.companion.AppModel
import app.qproof.companion.Prepared
import app.qproof.companion.middle
import app.qproof.companion.sats
import kotlinx.coroutines.delay

private val sheetColor = Color(0xFF0B0F0D)

enum class WalletKind(val title: String, val help: String) {
    Sparrow("Sparrow", "Tools → Sign/Verify Message. Paste the address and the line, press Sign, then copy the signature. Works with Ledger, Trezor, Jade and Keystone connected to Sparrow."),
    Electrum("Electrum", "Tools → Sign/Verify Message. Paste the address and the line, press Sign, then copy the signature."),
    Coldcard("Coldcard", "Easiest through Sparrow with the Coldcard connected. Signing on the Coldcard itself (SD card, NFC or QR on a Q) also works; make sure it signs with the address shown here."),
    BlueWallet("BlueWallet", "Open the wallet → the coin's address → Sign/Verify. Paste the line, sign, and copy the signature."),
    Trezor("Trezor or BitBox", "In Trezor Suite or the BitBox app, open Sign message, choose the address, paste the line and sign."),
    Other("Another wallet", "Look for \"Sign message\" in your wallet. Choose the address shown here, paste the line exactly, and copy the signature it gives you."),
}

@Composable
private fun StepDots(count: Int, current: Int) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
        repeat(count) { i ->
            Box(Modifier.padding(horizontal = 4.dp).size(if (i == current) 22.dp else 8.dp, 8.dp).clip(CircleShape)
                .background(if (i <= current) QP.green else QP.hairline))
        }
    }
}

/** Three steps: sign the companion's line in your wallet, paste the signature back, done (stamping starts). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignFlowSheet(model: AppModel, coinID: String, onDismiss: () -> Unit) {
    var step by remember { mutableIntStateOf(0) }
    var prepared by remember { mutableStateOf<Prepared?>(null) }
    var signature by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var showQR by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var wallet by remember { mutableStateOf(WalletKind.Sparrow) }
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current

    // Runs again once the key words are entered, when the key isn't kept on this phone.
    LaunchedEffect(coinID, model.wordsEntered) {
        if (prepared != null) return@LaunchedEffect
        val coin = model.coin(coinID) ?: return@LaunchedEffect
        error = null
        try { prepared = model.prepare(coin) } catch (e: Exception) { error = e.message }
    }

    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = sheetColor) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp)) {
            StepDots(3, step)
            AnimatedContent(step, label = "sign") { s ->
                Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                    when (s) {
                        0 -> {
                            Heading("Sign this line", "In your wallet, choose Sign message, pick the address below and sign this exact line.")
                            val p = prepared
                            if (p == null) { if (error == null) Spinner() }
                            else {
                                GlassCard(glow = true) {
                                    Text(p.line, style = QP.mono(15, FontWeight.Medium))
                                    Box(Modifier.fillMaxWidth().height(1.dp).background(QP.hairline))
                                    Text("Sign with address", color = QP.tertiary, fontSize = 12.sp)
                                    Text(p.address, style = QP.mono(13), color = QP.secondary)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    QPButton(if (copied) "Copied" else "Copy", Modifier.weight(1f), if (copied) Icons.Filled.Check else Icons.Filled.ContentCopy, prominent = false) {
                                        clipboard.setText(AnnotatedString(p.line)); copied = true
                                    }
                                    QPButton("QR", Modifier.weight(1f), Icons.Filled.QrCode, prominent = false) { showQR = !showQR }
                                    QPButton("Share", Modifier.weight(1f), Icons.Filled.IosShare, prominent = false) { shareText(context, "Line to sign", p.line) }
                                }
                                if (showQR) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QRCode(p.line) }
                                Text(p.note, color = QP.tertiary, fontSize = 13.sp)
                                if (model.network.isTest) Notice(NoticeKind.Info, "This coin is on ${model.network.title}. Open your wallet on ${model.network.title} too; in Sparrow that's Tools → Restart In → ${model.network.title}.")
                                GlassCard(padding = 16) {
                                    Text("Your wallet", color = QP.tertiary, fontSize = 12.sp)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        WalletKind.entries.take(3).forEach { WalletChip(it, wallet == it) { wallet = it } }
                                    }
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        WalletKind.entries.drop(3).forEach { WalletChip(it, wallet == it) { wallet = it } }
                                    }
                                    Text(wallet.help, color = QP.secondary, fontSize = 14.sp)
                                }
                                QPButton("I've signed it", icon = Icons.AutoMirrored.Filled.ArrowForward) { step = 1 }
                            }
                        }
                        1 -> {
                            Heading("Paste the signature", "Your wallet shows it after signing. It's a long line of letters and numbers.")
                            OutlinedTextField(signature, { signature = it }, Modifier.fillMaxWidth().height(140.dp), textStyle = QP.mono(14),
                                shape = RoundedCornerShape(22.dp), colors = fieldColors(),
                                trailingIcon = { Text("Paste", color = QP.green, modifier = Modifier.clickable { signature = clipboard.getText()?.text?.trim() ?: "" }.padding(12.dp)) })
                            QPButton("Check signature", icon = Icons.Filled.VerifiedUser, enabled = signature.isNotBlank()) {
                                val p = prepared ?: return@QPButton
                                val coin = model.coin(coinID) ?: return@QPButton
                                error = null
                                try {
                                    model.finish(coin, p, signature)
                                    step = 2
                                    model.launchStamp(coinID)
                                } catch (e: Exception) { error = e.message }
                            }
                            Text("Back to the line", color = QP.secondary, modifier = Modifier.clickable { step = 0 }.padding(8.dp))
                        }
                        else -> {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                                Icon(Icons.Filled.Shield, null, tint = QP.green, modifier = Modifier.size(72.dp))
                            }
                            Heading("Receipt saved", "Your wallet's signature checks out, and the receipt is saved. Q-Proof is sending its fingerprint to the timestamp calendars and keeps trying until one answers.")
                            Notice(NoticeKind.Warning, "Don't spend this coin until it says Protected.")
                            QPButton("Done", icon = Icons.Filled.Check) { onDismiss() }
                        }
                    }
                    error?.let { Notice(NoticeKind.Error, it) }
                }
            }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.WalletChip(kind: WalletKind, selected: Boolean, onClick: () -> Unit) {
    Text(kind.title, fontSize = 12.sp, maxLines = 1, color = if (selected) Color.Black else QP.text,
        modifier = Modifier.weight(1f).clip(CircleShape).background(if (selected) QP.green else QP.glass).clickable { onClick() }
            .padding(vertical = 8.dp, horizontal = 6.dp))
}

/** After a committed coin is spent: mark where each output went, sign one custody proof, hand it over. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PassOnSheet(model: AppModel, coinID: String, onDismiss: () -> Unit) {
    var spend by remember { mutableStateOf<AppModel.Spend?>(null) }
    val roles = remember { mutableStateMapOf<Int, Int>() } // 0 recipient, 1 my change, 2 not Q-Proof
    val keys = remember { mutableStateMapOf<Int, String>() }
    var handover by remember { mutableStateOf<AppModel.Handover?>(null) }
    var part by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current

    // A coin already passed on shares the proof it handed over; there is nothing to mark again.
    var resend by remember(coinID) { mutableStateOf(model.coin(coinID)?.custodyBundle != null) }
    LaunchedEffect(coinID) {
        val coin = model.coin(coinID) ?: return@LaunchedEffect
        try {
            val s = model.spend(coin)
            spend = s
            // Shares only the stored proof; without a consistent one, the usual marking step follows instead.
            if (resend) model.resend(coin, s).let { if (it != null) handover = it else resend = false }
        } catch (e: Exception) { error = e.message }
    }
    LaunchedEffect(handover) {
        val n = handover?.qrParts?.size ?: 0
        while (n > 1) { delay(900); part = (part + 1) % n }
    }

    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = sheetColor) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (resend) Heading("Share custody proof")
            else Heading("Pass on protection", "Your coin was spent. Mark where each part went; Q-Proof signs a proof the recipient can check.")
            val s = spend
            if (s == null || (resend && handover == null)) { if (error == null) Spinner() else Notice(NoticeKind.Error, error!!) }
            else {
                if (!resend) s.info.outputs.forEach { out ->
                    GlassCard(padding = 16) {
                        Row {
                            Text(out.valueSats.sats, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            Text(out.address?.middle(6) ?: "—", style = QP.mono(12), color = QP.tertiary)
                        }
                        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                            listOf("Recipient", "My change", "Not Q-Proof").forEachIndexed { i, label ->
                                SegmentedButton(selected = (roles[out.vout] ?: 2) == i, onClick = { roles[out.vout] = i },
                                    shape = SegmentedButtonDefaults.itemShape(i, 3)) { Text(label, fontSize = 12.sp, maxLines = 1) }
                            }
                        }
                        if (roles[out.vout] == 0) {
                            OutlinedTextField(keys[out.vout] ?: "", { keys[out.vout] = it.trim() }, Modifier.fillMaxWidth(),
                                placeholder = { Text("Recipient's key code (key_…)") }, textStyle = QP.mono(13), singleLine = true,
                                shape = RoundedCornerShape(16.dp), colors = fieldColors())
                        }
                    }
                }
                error?.let { Notice(NoticeKind.Error, it) }
                val h = handover
                if (h == null) {
                    QPButton("Sign custody proof", icon = Icons.Filled.Draw) {
                        val coin = model.coin(coinID) ?: return@QPButton
                        val me = model.identity ?: return@QPButton
                        val recipients = mutableMapOf<Int, String>()
                        for ((vout, role) in roles) when (role) {
                            1 -> recipients[vout] = me.keyId
                            0 -> {
                                val k = keys[vout].orEmpty()
                                if (!Regex("^key_[a-f0-9]{96}$").matches(k)) { error = "Output ${vout + 1} needs the recipient's key code. They find it in Q-Proof → Key."; return@QPButton }
                                recipients[vout] = k
                            }
                        }
                        error = null
                        try { handover = model.passOn(coin, s, recipients) } catch (e: Exception) { error = e.message }
                    }
                } else {
                    GlassCard(glow = true) {
                        Text("Custody proof signed", color = QP.green, fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
                        Text("Send it to the recipient, or let them scan the codes. They open it in Q-Proof → Verify.", color = QP.secondary)
                        QPButton("Send proof", icon = Icons.Filled.IosShare) { shareText(context, "Q-Proof custody proof", h.text) }
                        if (h.qrParts.isNotEmpty()) {
                            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QRCode(h.qrParts[part % h.qrParts.size]) }
                            if (h.qrParts.size > 1) Text("Part ${part % h.qrParts.size + 1} of ${h.qrParts.size}. The codes cycle; hold steady until every part is read.",
                                color = QP.tertiary, fontSize = 13.sp)
                        }
                    }
                }
            }
        }
    }
}
