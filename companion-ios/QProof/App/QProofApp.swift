import SwiftUI

@main
struct QProofApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(QP.green)
                .task {
                    AppModel.clearShared()   // files left from the last run's share sheet
                    #if DEBUG
                    if Demo.isOn { await model.startDemo(); return }
                    #endif
                    await model.bootstrap()
                }
                .onChange(of: phase) { _, now in
                    if now == .background { model.wentToBackground() }
                    if now == .active, model.started { Task { await model.refresh() } }
                }
                // Checks for new Bitcoin blocks every two minutes while the app is in front (blocks come about
                // every ten); the loop stops when the app goes to the background.
                .task(id: phase) {
                    guard phase == .active else { return }
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(120))
                        if Task.isCancelled { break }
                        if model.started { await model.refresh() }
                    }
                }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ZStack {
            #if DEBUG
            if Demo.isOn && model.started {
                DemoRoot()
            } else {
                content
            }
            #else
            content
            #endif
        }
        .overlay {
            if model.locked { LockView().transition(.opacity) }
        }
        .animation(QP.gentle, value: model.identity)
        .animation(QP.gentle, value: model.started)
        .animation(QP.gentle, value: model.locked)
    }

    @ViewBuilder
    private var content: some View {
        ZStack {
            if !model.started {
                GlowBackground(strength: 0.6)
                ProgressView().tint(QP.green)
            } else if model.identity == nil && model.keyStored {
                StartFailedView()
                    .transition(.opacity)
            } else if model.identity == nil {
                OnboardingView()
                    .transition(.opacity)
            } else {
                MainTabs()
                    .transition(.opacity.combined(with: .scale(scale: 1.02)))
            }
        }
    }
}

struct MainTabs: View {
    @State private var selection: Int

    init(selection: Int = 0) { _selection = State(initialValue: selection) }

    var body: some View {
        TabView(selection: $selection) {
            Tab("Coins", systemImage: "bitcoinsign.circle", value: 0) { CoinsView() }
            Tab("Verify", systemImage: "checkmark.seal", value: 1) { VerifyView() }
            Tab("Key", systemImage: "key.horizontal", value: 2) { KeyView() }
        }
        .qpMinimizeTabBarOnScroll()
    }
}

/// Covers the app until Face ID, Touch ID or the passcode opens it (only when the user turned the lock on).
struct LockView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var phase
    @State private var cameBack = false
    @State private var breathe = false
    @State private var kind = LockKind.current()

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            GlowBackground(strength: 0.6)
            VStack(spacing: 22) {
                ZStack {
                    Circle().stroke(QP.green.opacity(0.25), lineWidth: 1)
                        .frame(width: 128, height: 128)
                        .scaleEffect(breathe ? 1.08 : 0.94)
                        .opacity(breathe ? 0.2 : 0.7)
                    Image(systemName: "lock.fill")
                        .font(.system(size: 40, weight: .semibold))
                        .foregroundStyle(QP.green)
                        .frame(width: 96, height: 96)
                        .qpGlass(.regular.tint(QP.green.opacity(0.14)), in: .circle)
                        .shadow(color: QP.green.opacity(0.45), radius: 30)
                }
                VStack(spacing: 8) {
                    Text("Q-Proof is locked").font(.title2.bold())
                    if kind.available {
                        Text("Your coins and receipts are hidden until you unlock.")
                            .font(.subheadline).foregroundStyle(QP.secondary).multilineTextAlignment(.center)
                    }
                }
                if kind.available {
                    QPButton("Unlock with \(kind.name)", systemImage: kind.symbol) { _ = await model.unlock() }
                        .frame(maxWidth: 300)
                } else {
                    // The passcode was turned off after Q-Proof's lock was turned on, so iOS can't ask for it any more.
                    // Turning it off took the old passcode, so the person here knew it: let them in rather than lock them out for good.
                    Notice(kind: .warning, text: "This iPhone no longer has a passcode, so Q-Proof can't ask for it. Set one in Settings, under Face ID & Passcode, to keep the lock, or open Q-Proof without it.")
                    QPButton("Open without the lock", systemImage: "lock.open", prominent: false) { model.openWithoutLock() }
                        .frame(maxWidth: 300)
                }
            }
            .padding(24)
            .onAppear { withAnimation(.easeInOut(duration: 2).repeatForever()) { breathe = true } }
        }
        // Asks once when the app comes back to the front; after a cancel, the Unlock button asks again.
        .task { if phase == .active, kind.available { _ = await model.unlock() } }
        .onChange(of: phase) { old, now in
            if old == .background { cameBack = true }
            if now == .active { kind = .current() }
            if now == .active, cameBack, kind.available { cameBack = false; Task { _ = await model.unlock() } }
        }
        .animation(QP.spring, value: kind.available)
    }
}
