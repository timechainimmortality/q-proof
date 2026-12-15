package app.qproof.companion.ui

import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.FormatListNumbered
import androidx.compose.material.icons.filled.IosShare
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.KeyOff
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.RadioButtonUnchecked
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.Notes
import androidx.compose.material.icons.filled.Smartphone
import androidx.compose.material.icons.filled.ViewInAr
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.qproof.companion.AppModel
import app.qproof.companion.BitcoinNetwork
import app.qproof.companion.middle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.NumberFormat

/** The Q-Proof key: the code people send protection to, how the key is guarded, the backup, and the few settings there are. */
@Composable
fun KeyScreen(model: AppModel, contentPadding: PaddingValues) {
    var words by remember { mutableStateOf<List<String>?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var keyNote by remember { mutableStateOf<String?>(null) }
    var wordsSheet by remember { mutableStateOf<WordsPurpose?>(null) }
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

            SectionLabel("Protection")
            KeyPlaceCard(model, keyNote, { keyNote = it }) { wordsSheet = it }
            LockCard(model)
            QdayCard(model)

            SectionLabel("Your receipts")
            GlassCard {
                CardTitle("Backup", Icons.Filled.Save)
                Text("Receipts live only on this phone. A backup holds this network's coins, encrypted with your key, so your 24 key words open it on a new phone.", color = QP.secondary, fontSize = 14.sp)
                QPButton("Make backup", icon = Icons.Filled.Save) {
                    try { shareText(context, "Q-Proof backup (${model.network.title})", model.backupText()) } catch (e: Exception) { error = e.message }
                }
                QPButton("Open a backup", icon = Icons.Filled.Download, prominent = false) { restore.launch(arrayOf("*/*")) }
            }
            GlassCard {
                CardTitle("Key words", Icons.Filled.FormatListNumbered)
                AnimatedContent(words, transitionSpec = { fadeIn(tween(300)) togetherWith fadeOut(tween(200)) }, label = "words") { w ->
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (w != null) {
                            WordGrid(w)
                            QPButton("Hide", icon = Icons.Filled.VisibilityOff, prominent = false) { words = null }
                        } else {
                            Text("The 24 words are your key. Anyone who sees them can sign for your coins.", color = QP.tertiary, fontSize = 13.sp)
                            QPButton("Show key words", icon = Icons.Filled.Fingerprint, prominent = false) {
                                if (model.demo) words = model.keyWords() else reveal()
                            }
                        }
                    }
                }
            }

            SectionLabel("Connection")
            GlassCard {
                CardTitle("Network", Icons.Filled.Language)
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
                CardTitle("Chain server", Icons.Filled.Dns)
                var text by remember(model.network) { mutableStateOf(model.chainServerText) }
                OutlinedTextField(text, { text = it; model.chainServerText = it }, Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text(model.network.defaultServer, style = QP.mono(13)) }, textStyle = QP.mono(13),
                    shape = RoundedCornerShape(16.dp), colors = fieldColors())
                Text("Where Q-Proof reads transactions. A public server learns which addresses you look up; use your own for privacy.", color = QP.tertiary, fontSize = 13.sp)
            }
            AnimatedVisibility(message != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) { message?.let { Notice(NoticeKind.Info, it) } }
            AnimatedVisibility(error != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) { error?.let { Notice(NoticeKind.Error, it) } }
        }
    }
    wordsSheet?.let { purpose ->
        WordsDialog(purpose, onDismiss = { wordsSheet = null }) { words ->
            when (purpose) {
                WordsPurpose.Enter -> model.enterWords(words)
                WordsPurpose.WordsOnly -> { model.keepKeyInWordsOnly(words); keyNote = "Your key is no longer on this phone. Keep your 24 words safe." }
                WordsPurpose.OnPhone -> { model.enterWords(words); model.keepKeyOnPhone(); keyNote = "Your key is kept on this phone again." }
            }
            wordsSheet = null
        }
    }
}

// ---- Pieces shared by the cards

@Composable
private fun SectionLabel(text: String) =
    Text(text.uppercase(), color = QP.tertiary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.4.sp,
        modifier = Modifier.padding(start = 6.dp, top = 8.dp))

@Composable
private fun CardTitle(title: String, icon: ImageVector, trailing: @Composable () -> Unit = {}) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(icon, null, tint = QP.green.copy(alpha = 0.9f), modifier = Modifier.size(20.dp))
        Text(title, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, modifier = Modifier.weight(1f))
        trailing()
    }
}

/** A small dot that breathes while something is live. */
@Composable
private fun StatusDot(color: Color, live: Boolean = false) {
    val t = rememberInfiniteTransition(label = "dot").animateFloat(1f, 1.25f, infiniteRepeatable(tween(1100), RepeatMode.Reverse), label = "s")
    Box(Modifier.padding(top = 5.dp).size(8.dp).scale(if (live) t.value else 1f)
        .drawBehind { drawCircle(color.copy(alpha = 0.25f), radius = size.minDimension * 0.9f) }
        .clip(CircleShape).background(color))
}

@Composable
private fun StatusRow(color: Color, text: String, live: Boolean = false) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        StatusDot(color, live)
        Text(text, color = QP.secondary, fontSize = 13.sp)
    }
}

/** The key words, numbered, in two columns. */
@Composable
private fun WordGrid(words: List<String>) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        words.chunked(2).forEachIndexed { row, pair ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                pair.forEachIndexed { col, w ->
                    Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(Color.White.copy(alpha = 0.05f)).padding(horizontal = 10.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("${row * 2 + col + 1}", style = QP.mono(12), color = QP.tertiary, modifier = Modifier.width(22.dp))
                        Text(w, style = QP.mono(15, FontWeight.Medium))
                    }
                }
            }
        }
    }
}

/** What this phone can lock Q-Proof with. */
data class LockMethod(val available: Boolean, val name: String, val biometric: Boolean)

fun lockMethod(context: Context): LockMethod {
    val secure = (context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isDeviceSecure
    val bio = BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
    return LockMethod(secure, if (bio) "fingerprint or face" else "screen lock", bio)
}

private fun hasStrongBox(context: Context) =
    Build.VERSION.SDK_INT >= 28 && context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)

@Composable
fun LockBadge() {
    val t = rememberInfiniteTransition(label = "ring").animateFloat(0f, 1f, infiniteRepeatable(tween(2000), RepeatMode.Reverse), label = "r")
    Box(Modifier.size(132.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(128.dp).scale(0.94f + 0.14f * t.value).border(1.dp, QP.green.copy(alpha = 0.45f * (1f - t.value) + 0.1f), CircleShape))
        Box(Modifier.size(96.dp)
            .drawBehind { for (i in 1..4) drawCircle(QP.green.copy(alpha = 0.03f), radius = size.minDimension / 2 + (i * 8).dp.toPx()) }
            .clip(CircleShape).background(QP.green.copy(alpha = 0.12f)).border(1.dp, QP.green.copy(alpha = 0.3f), CircleShape),
            contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Lock, null, tint = QP.green, modifier = Modifier.size(40.dp))
        }
    }
}

// ---- Where the key is kept

@Composable
private fun KeyPlaceCard(model: AppModel, note: String?, setNote: (String?) -> Unit, openSheet: (WordsPurpose) -> Unit) {
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(note) { if (note != null) { delay(5000); setNote(null) } }
    GlassCard {
        CardTitle("Where your key is kept", Icons.Filled.Key)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PlaceTile("On this phone", "Signs right away", Icons.Filled.Smartphone, model.keyOnPhone, Modifier.weight(1f)) {
                if (!model.keyOnPhone) {
                    error = null; setNote(null)
                    if (model.wordsEntered) scope.launch {
                        try { model.keepKeyOnPhone(); setNote("Your key is kept on this phone again.") } catch (e: Exception) { error = e.message }
                    } else openSheet(WordsPurpose.OnPhone)
                }
            }
            PlaceTile("In my key words", "Typed each time", Icons.Filled.Notes, !model.keyOnPhone, Modifier.weight(1f)) {
                if (model.keyOnPhone) { error = null; setNote(null); openSheet(WordsPurpose.WordsOnly) }
            }
        }
        val state = when { model.keyOnPhone -> 0; model.wordsEntered -> 1; else -> 2 }
        AnimatedContent(state, transitionSpec = { fadeIn(tween(350)) togetherWith fadeOut(tween(200)) }, label = "place") { s ->
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                when (s) {
                    0 -> StatusRow(QP.green, "Sealed by the Android Keystore on this phone. Signing needs nothing more.")
                    1 -> {
                        StatusRow(QP.green, "Key words in use. Forgotten as soon as Q-Proof leaves the screen.", live = true)
                        QPButton("Forget the words now", icon = Icons.Filled.VisibilityOff, prominent = false) { model.forgetWords() }
                    }
                    else -> {
                        StatusRow(QP.amber, "Q-Proof asks for your 24 words when you sign, back up or pass a coin on.")
                        QPButton("Enter key words", icon = Icons.Filled.Key, prominent = false) { error = null; openSheet(WordsPurpose.Enter) }
                    }
                }
            }
        }
        AnimatedVisibility(note != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.CheckCircle, null, tint = QP.green, modifier = Modifier.size(16.dp))
                Text(note ?: "", color = QP.green, fontSize = 13.sp)
            }
        }
        AnimatedVisibility(error != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) { Notice(NoticeKind.Error, error ?: "") }
    }
}

@Composable
private fun PlaceTile(title: String, detail: String, icon: ImageVector, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val haptics = LocalHapticFeedback.current
    val edge by animateColorAsState(if (selected) QP.green.copy(alpha = 0.55f) else QP.glassEdge, tween(350), label = "edge")
    val fill by animateColorAsState(if (selected) QP.green.copy(alpha = 0.10f) else QP.glass, tween(350), label = "fill")
    val tint by animateColorAsState(if (selected) QP.green else QP.secondary, tween(350), label = "tint")
    val shape = RoundedCornerShape(22.dp)
    Column(
        modifier
            .drawBehind {
                if (selected) for (i in 1..3) {
                    val g = (i * 5).dp.toPx()
                    drawRoundRect(QP.green.copy(alpha = 0.04f), androidx.compose.ui.geometry.Offset(-g, -g),
                        androidx.compose.ui.geometry.Size(size.width + 2 * g, size.height + 2 * g), androidx.compose.ui.geometry.CornerRadius(22.dp.toPx() + g))
                }
            }
            .clip(shape).background(fill).border(BorderStroke(1.dp, edge), shape)
            .clickable { haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove); onClick() }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(42.dp).clip(CircleShape).background(if (selected) QP.green.copy(alpha = 0.16f) else Color.White.copy(alpha = 0.06f)), contentAlignment = Alignment.Center) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.weight(1f))
            AnimatedContent(selected, transitionSpec = { fadeIn(tween(250)) togetherWith fadeOut(tween(150)) }, label = "check") { on ->
                Icon(if (on) Icons.Filled.CheckCircle else Icons.Filled.RadioButtonUnchecked, null, tint = if (on) QP.green else QP.tertiary, modifier = Modifier.size(22.dp))
            }
        }
        Text(title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1)
        Text(detail, color = QP.secondary, fontSize = 12.sp, maxLines = 1)
    }
}

// ---- Lock

@Composable
private fun LockCard(model: AppModel) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var method by remember { mutableStateOf(lockMethod(context)) }
    val strongBox = remember { hasStrongBox(context) }
    var note by remember { mutableStateOf<String?>(null) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { method = lockMethod(context) }
    GlassCard {
        CardTitle("Lock", if (method.biometric) Icons.Filled.Fingerprint else Icons.Filled.Lock)
        SettingSwitch("Lock with your ${method.name}", "Asked each time Q-Proof opens or comes back to the front.",
            checked = model.settings.lockOnOpen, enabled = method.available || model.settings.lockOnOpen) { on ->
            note = null
            authenticate(context, model, if (on) "Lock Q-Proof when it opens" else "Stop locking Q-Proof", onError = { note = it }) {
                try { model.setLockOnOpen(on) } catch (e: Exception) { note = e.message }
            }
        }
        AnimatedVisibility(!method.available, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
            Notice(NoticeKind.Warning, "This phone has no screen lock, so Q-Proof can't lock yet. Set a PIN, pattern or password in Settings, under Security, then come back.")
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(QP.hairline))
        SettingSwitch("Keep keys in StrongBox", if (strongBox) "The keys that guard your key and receipts move into this phone's separate security chip."
                else "This phone has no StrongBox chip, so the keys stay in the Android Keystore.",
            checked = model.settings.strongBox, enabled = strongBox || model.settings.strongBox, icon = Icons.Filled.Memory) { on ->
            note = null
            scope.launch { try { model.setStrongBox(on) } catch (e: Exception) { note = e.message } }
        }
        AnimatedVisibility(note != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) { Notice(NoticeKind.Info, note ?: "") }
    }
}

@Composable
private fun SettingSwitch(title: String, detail: String, checked: Boolean, enabled: Boolean, icon: ImageVector? = null, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, fontSize = 15.sp, color = if (enabled) QP.text else QP.tertiary)
            Text(detail, fontSize = 13.sp, color = QP.tertiary)
        }
        Switch(checked, onChange, enabled = enabled, colors = SwitchDefaults.colors(
            checkedTrackColor = QP.green.copy(alpha = 0.85f), checkedThumbColor = Color.White,
            uncheckedTrackColor = QP.glass, uncheckedBorderColor = QP.glassEdge, uncheckedThumbColor = QP.secondary))
    }
}

// ---- Q-Day

@Composable
private fun QdayCard(model: AppModel) {
    var text by remember { mutableStateOf(model.settings.qdayHeight?.toString() ?: "") }
    var bad by remember { mutableStateOf(false) }
    val q = model.settings.qdayHeight
    val tip = model.tipHeight
    fun set(t: String) { text = t; bad = !model.setQday(t) }
    GlassCard {
        CardTitle("Q-Day", Icons.Filled.Bolt) {
            AnimatedVisibility(q != null, enter = fadeIn(), exit = fadeOut()) {
                Text("Set", color = QP.amber, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clip(CircleShape).background(QP.amber.copy(alpha = 0.14f)).padding(horizontal = 10.dp, vertical = 4.dp))
            }
        }
        Text("The block after which Bitcoin signatures can no longer be trusted. Leave it empty until that day comes.", color = QP.secondary, fontSize = 13.sp)
        OutlinedTextField(text, { set(it.filter { c -> !c.isWhitespace() }) }, Modifier.fillMaxWidth(), singleLine = true, isError = bad,
            placeholder = { Text("No Q-Day set", style = QP.mono(16)) }, textStyle = QP.mono(17, FontWeight.Medium),
            leadingIcon = { Icon(Icons.Filled.ViewInAr, null, tint = QP.tertiary) },
            trailingIcon = { if (text.isNotEmpty()) IconButton({ set("") }) { Icon(Icons.Filled.Close, "Clear", tint = QP.tertiary) } },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            shape = RoundedCornerShape(18.dp), colors = fieldColors())
        AnimatedContent(Triple(bad, q, tip), transitionSpec = { fadeIn(tween(300)) togetherWith fadeOut(tween(150)) }, label = "qday") { (b, h, t) ->
            when {
                b -> Notice(NoticeKind.Error, "Only a whole block number, like 950000. The last good value is kept.")
                h != null -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Filled.Verified, null, tint = QP.amber, modifier = Modifier.size(16.dp).padding(top = 2.dp))
                    Text(qdayLine(h, t), color = QP.amber, fontSize = 13.sp)
                }
                else -> Text("Off. Q-Proof checks as of the newest block.", color = QP.tertiary, fontSize = 13.sp)
            }
        }
        if (tip != null && q != tip) {
            Row(Modifier.clip(CircleShape).clickable { set(tip.toString()) }.padding(vertical = 4.dp, horizontal = 2.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Filled.ArrowDownward, null, tint = QP.green, modifier = Modifier.size(16.dp))
                Text("Use the newest block, ${fmt(tip)}", color = QP.green, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

private fun fmt(n: Int): String = NumberFormat.getIntegerInstance().format(n)

private fun qdayLine(h: Int, tip: Int?): String = when {
    tip == null -> "Commitments stamped after block ${fmt(h)} don't count, and on the main network neither do coins funded after it."
    h == tip -> "Commitments stamped after block ${fmt(h)}, the newest one, don't count."
    h < tip -> "Commitments stamped after block ${fmt(h)} don't count. That block was ${fmt(tip - h)} blocks ago, about ${approx(tip - h)}."
    else -> "Block ${fmt(h)} is about ${approx(h - tip)} away. Until then nothing changes."
}

/** Roughly how long a number of blocks takes, at ten minutes a block. */
private fun approx(blocks: Int): String {
    val m = blocks.toLong() * 10
    return when {
        m < 120 -> "${maxOf(m, 10)} minutes"
        m < 48 * 60 -> "${m / 60} hours"
        m < 60L * 24 * 60 -> "${m / (24 * 60)} days"
        m < 24L * 30 * 24 * 60 -> "${m / (30 * 24 * 60)} months"
        else -> "${m / (365 * 24 * 60)} years"
    }
}

// ---- The key words screen

enum class WordsPurpose { Enter, WordsOnly, OnPhone }

private enum class Check { Typing, Checking, Valid, Invalid, TooMany }

/**
 * The 24 key words, typed in: to use the key this session, to stop keeping it on the phone, or to keep it here again.
 * A full-screen glass sheet: the count fills as they're typed, and at 24 the words are checked before the button wakes up.
 */
@Composable
fun WordsDialog(purpose: WordsPurpose, onDismiss: () -> Unit, action: suspend (String) -> Unit) {
    var words by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var check by remember { mutableStateOf(Check.Typing) }
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val haptics = LocalHapticFeedback.current
    val model = LocalWordsChecker.current
    val list = words.lowercase().split(Regex("[\\s,]+")).filter { it.isNotEmpty() }
    val cleaned = list.joinToString(" ")
    val accent = if (purpose == WordsPurpose.WordsOnly) QP.amber else QP.green
    val shown = remember { MutableTransitionState(false).apply { targetState = true } }
    var closing by remember { mutableStateOf(false) }
    fun close() { if (!closing) { closing = true; shown.targetState = false } }
    LaunchedEffect(shown.currentState, shown.isIdle) { if (closing && shown.isIdle && !shown.currentState) onDismiss() }

    LaunchedEffect(cleaned) {
        error = null
        check = when {
            list.size < 24 -> Check.Typing
            list.size > 24 -> Check.TooMany
            else -> {
                check = Check.Checking
                delay(150)
                if (model(cleaned)) Check.Valid.also { haptics.performHapticFeedback(HapticFeedbackType.LongPress) } else Check.Invalid
            }
        }
    }

    Dialog(onDismissRequest = { close() }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler { close() }
        AnimatedVisibility(shown, enter = fadeIn(tween(250)) + slideInVertically(spring(dampingRatio = 0.86f, stiffness = 300f)) { it / 6 },
            exit = fadeOut(tween(200)) + slideOutVertically(tween(220)) { it / 8 }) {
            GlowScreen {
                Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp)) {
                    Row(Modifier.clip(CircleShape).background(QP.glass).border(1.dp, QP.glassEdge, CircleShape).clickable { close() }
                        .padding(horizontal = 16.dp, vertical = 8.dp)) { Text("Cancel", color = QP.green, fontSize = 15.sp) }
                    Box(Modifier.size(68.dp)
                        .drawBehind { for (i in 1..4) drawCircle(accent.copy(alpha = 0.03f), radius = size.minDimension / 2 + (i * 6).dp.toPx()) }
                        .clip(CircleShape).background(accent.copy(alpha = 0.14f)).border(1.dp, accent.copy(alpha = 0.3f), CircleShape),
                        contentAlignment = Alignment.Center) {
                        Icon(when (purpose) { WordsPurpose.Enter -> Icons.Filled.Key; WordsPurpose.WordsOnly -> Icons.Filled.Notes; WordsPurpose.OnPhone -> Icons.Filled.Smartphone },
                            null, tint = accent, modifier = Modifier.size(30.dp))
                    }
                    Heading(
                        when (purpose) { WordsPurpose.Enter -> "Enter your key words"; WordsPurpose.WordsOnly -> "Keep your key in your words"; WordsPurpose.OnPhone -> "Keep your key on this phone" },
                        when (purpose) {
                            WordsPurpose.Enter -> "Your key isn't kept on this phone. The words are used until Q-Proof leaves the screen."
                            WordsPurpose.WordsOnly -> "Type your 24 words once to show you have them. Then the key leaves this phone."
                            WordsPurpose.OnPhone -> "Type your 24 words once. Q-Proof then keeps the key on this phone, sealed by the Android Keystore."
                        })
                    if (purpose == WordsPurpose.WordsOnly)
                        Notice(NoticeKind.Warning, "Your key will be removed from this phone. Without your 24 words, no one can sign for your coins, including you.")
                    val edge by animateColorAsState(when (check) { Check.Valid -> QP.green.copy(alpha = 0.6f); Check.Invalid, Check.TooMany -> QP.amber.copy(alpha = 0.6f); else -> QP.glassEdge }, label = "edge")
                    OutlinedTextField(words, { words = it }, Modifier.fillMaxWidth().heightIn(min = 170.dp), textStyle = QP.mono(16),
                        placeholder = { Text("word1 word2 word3 …", style = QP.mono(16), color = QP.tertiary) }, shape = RoundedCornerShape(22.dp),
                        colors = fieldColors().copy(focusedIndicatorColor = edge, unfocusedIndicatorColor = edge),
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, capitalization = KeyboardCapitalization.None, keyboardType = KeyboardType.Password))
                    WordMeter(list.size, check)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) {
                            AnimatedContent(check, transitionSpec = { fadeIn(tween(250)) togetherWith fadeOut(tween(150)) }, label = "check") { c ->
                                when (c) {
                                    Check.Typing -> Text("${list.size} of 24 words", color = QP.tertiary, fontSize = 13.sp)
                                    Check.Checking -> Text("Checking…", color = QP.secondary, fontSize = 13.sp)
                                    Check.Valid -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Icon(Icons.Filled.Verified, null, tint = QP.green, modifier = Modifier.size(16.dp))
                                        Text("Valid key words", color = QP.green, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    Check.Invalid -> Text("These words don't add up. Check the spelling and the order.", color = QP.amber, fontSize = 13.sp)
                                    Check.TooMany -> Text("That's ${list.size} words. A key has exactly 24.", color = QP.amber, fontSize = 13.sp)
                                }
                            }
                        }
                        Spacer(Modifier.width(10.dp))
                        Row(Modifier.clip(CircleShape).background(Color.White.copy(alpha = 0.10f)).border(1.dp, QP.glassEdge, CircleShape)
                            .clickable { clipboard.getText()?.text?.let { words = it } }.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.ContentPaste, null, tint = QP.text, modifier = Modifier.size(16.dp))
                            Text("Paste", fontSize = 14.sp)
                        }
                    }
                    AnimatedVisibility(error != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) { Notice(NoticeKind.Error, error ?: "") }
                    QPButton(when (purpose) { WordsPurpose.Enter -> "Use these words"; WordsPurpose.WordsOnly -> "Remove the key from this phone"; WordsPurpose.OnPhone -> "Keep the key here" },
                        icon = if (purpose == WordsPurpose.WordsOnly) Icons.Filled.KeyOff else Icons.Filled.CheckCircle, enabled = check == Check.Valid) {
                        try { action(cleaned) } catch (e: Exception) { haptics.performHapticFeedback(HapticFeedbackType.LongPress); error = e.message }
                    }
                }
            }
        }
    }
}

/** 24 small bars that fill as words are typed, green once the words check out. */
@Composable
private fun WordMeter(count: Int, check: Check) {
    val fill = when (check) { Check.Valid -> QP.green; Check.Invalid, Check.TooMany -> QP.amber; else -> QP.green.copy(alpha = 0.55f) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        repeat(24) { i ->
            val c by animateColorAsState(if (i < count) fill else Color.White.copy(alpha = 0.08f), tween(250), label = "bar$i")
            Box(Modifier.weight(1f).height(5.dp).clip(CircleShape).background(c))
        }
    }
}

/** How the words screen checks a full set of words; MainActivity provides the model's check. */
val LocalWordsChecker = androidx.compose.runtime.staticCompositionLocalOf<suspend (String) -> Boolean> { { true } }
