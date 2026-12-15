package app.qproof.companion

import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CurrencyBitcoin
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.launch
import app.qproof.companion.ui.AddCoinSheet
import app.qproof.companion.ui.CoinDetailScreen
import app.qproof.companion.ui.CoinsScreen
import app.qproof.companion.ui.GlowScreen
import app.qproof.companion.ui.KeyScreen
import app.qproof.companion.ui.Notice
import app.qproof.companion.ui.NoticeKind
import app.qproof.companion.ui.OnboardingScreen
import app.qproof.companion.ui.PassOnSheet
import app.qproof.companion.ui.QP
import app.qproof.companion.ui.QProofTheme
import app.qproof.companion.ui.SignFlowSheet
import app.qproof.companion.ui.Spinner
import app.qproof.companion.ui.StartFailedScreen
import app.qproof.companion.ui.VerifyScreen

class MainActivity : FragmentActivity() {
    private val model: AppModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Demo mode, debug builds only: --ez demo true --es screen coins|welcome|words|detail|stamping|sign|add|verify|key
        val demo = BuildConfig.DEBUG && intent.getBooleanExtra("demo", false)
        val screen = intent.getStringExtra("screen") ?: "coins"
        // Also when Android restores the app after closing it in the background: the model is new then and nothing is loaded.
        if (!model.started) { if (demo) model.startDemo() else model.bootstrap() }
        setContent { QProofTheme { Root(model, if (demo) screen else null) } }
    }
}

@Composable
private fun Root(model: AppModel, demoScreen: String?) {
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (model.started && !model.demo) scope.launch { model.refresh() } }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { model.wentToBackground() }
    // Checks for new Bitcoin blocks every two minutes while the app is in front (blocks come about every ten).
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                kotlinx.coroutines.delay(120_000)
                if (model.started && !model.demo) model.refresh()
            }
        }
    }
    val start = startScreen(model.started, model.keyStored, model.identity != null)
    when {
        start == StartScreen.Loading -> GlowScreen { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Spinner() } }
        model.startError != null && model.identity == null && demoScreen != null ->
            GlowScreen { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Notice(NoticeKind.Error, model.startError!!) } }
        demoScreen == "welcome" -> OnboardingScreen(model)
        demoScreen == "words" -> OnboardingScreen(model, demoWords = true)
        start == StartScreen.Failed -> StartFailedScreen(model)
        start == StartScreen.Welcome -> OnboardingScreen(model)
        model.locked -> app.qproof.companion.ui.LockScreen(model)
        else -> androidx.compose.runtime.CompositionLocalProvider(app.qproof.companion.ui.LocalWordsChecker provides { w -> model.wordsAreValid(w) }) {
            MainTabs(model, demoScreen)
            // Whatever needed the key (signing, a backup, passing on, the key words) asks for the words right here.
            if (model.wordsPrompt) app.qproof.companion.ui.WordsDialog(app.qproof.companion.ui.WordsPurpose.Enter,
                onDismiss = { model.wordsPrompt = false }) { words -> model.enterWords(words) }
        }
    }
}

@Composable
private fun MainTabs(model: AppModel, demoScreen: String?) {
    var tab by rememberSaveable { mutableIntStateOf(when (demoScreen) { "verify" -> 1; "key" -> 2; else -> 0 }) }
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(demoScreen == "add") }
    var signing by remember { mutableStateOf<String?>(null) }
    var passingOn by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(demoScreen, model.coins.size) {
        if (model.coins.size >= 3) when (demoScreen) {
            "detail" -> open = model.coins[0].id
            "stamping" -> open = model.coins[1].id
            "sign" -> signing = model.coins[2].id
        }
    }
    BackHandler(open != null) { open = null }

    Scaffold(
        containerColor = Color.Transparent,
        bottomBar = {
            NavigationBar(containerColor = Color.Black.copy(alpha = 0.72f), tonalElevation = 0.dp) {
                listOf(Triple("Coins", Icons.Filled.CurrencyBitcoin, 0), Triple("Verify", Icons.Filled.VerifiedUser, 1), Triple("Key", Icons.Filled.Key, 2)).forEach { (label, icon, i) ->
                    NavigationBarItem(selected = tab == i, onClick = { tab = i; open = null }, icon = { Icon(icon, label) }, label = { Text(label) },
                        colors = NavigationBarItemDefaults.colors(selectedIconColor = QP.green, selectedTextColor = QP.green,
                            indicatorColor = QP.green.copy(alpha = 0.14f), unselectedIconColor = QP.secondary, unselectedTextColor = QP.secondary))
                }
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize()) {
            AnimatedContent(targetState = tab to open, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "tabs") { (t, o) ->
                when {
                    t == 0 && o != null -> CoinDetailScreen(model, o, padding, onBack = { open = null }, onSign = { signing = o }, onPassOn = { passingOn = o })
                    t == 0 -> GlowScreen { CoinsScreen(model, padding, onOpen = { open = it }, onAdd = { adding = true }) }
                    t == 1 -> VerifyScreen(model, padding)
                    else -> KeyScreen(model, padding)
                }
            }
            // A soft fade under the status bar instead of a hard edge.
            Box(Modifier.fillMaxWidth().height(padding.calculateTopPadding() + 28.dp)
                .background(Brush.verticalGradient(listOf(Color.Black, Color.Black.copy(alpha = 0.7f), Color.Transparent))))
        }
    }
    if (adding) AddCoinSheet(model, onDismiss = { adding = false }) { coin -> adding = false; open = coin.id; tab = 0 }
    signing?.let { id -> SignFlowSheet(model, id) { signing = null } }
    passingOn?.let { id -> PassOnSheet(model, id) { passingOn = null } }
}
