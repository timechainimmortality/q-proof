import LocalAuthentication
import SwiftUI

/// The Q-Proof key: the code people send protection to, how the key is guarded, the backup, and the few settings there are.
struct KeyView: View {
    @Environment(AppModel.self) private var model
    @State private var words: [String]?
    @State private var backup: URL?
    @State private var restoring = false
    @State private var message: String?
    @State private var error: String?
    @State private var wordsSheet: WordsPurpose?
    @State private var keyNote: String?
    @State private var visible = false

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let id = model.identity {
                        GlassCard(glow: true) {
                            VStack(spacing: 14) {
                                Text("Your key code").font(.headline).frame(maxWidth: .infinity, alignment: .leading)
                                QRCode(text: id.keyId).frame(maxWidth: 220)
                                Text(id.keyId.middleShortened(12)).font(QP.mono(13)).foregroundStyle(QP.secondary).textSelection(.enabled)
                                Text("Someone passing protection on to you needs this code. It's safe to share.")
                                    .font(.footnote).foregroundStyle(QP.tertiary).multilineTextAlignment(.center)
                                ShareLink(item: id.keyId) {
                                    Label("Share key code", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 30)
                                }
                                .qpButtonStyle(prominent: false).controlSize(.large)
                            }
                        }
                    }

                    SectionLabel("Protection")
                    KeyPlaceCard(wordsSheet: $wordsSheet, note: $keyNote)
                    LockCard()
                    QdayCard()

                    SectionLabel("Your receipts")
                    section("Backup", systemImage: "externaldrive") {
                        Text("Receipts live only on this phone. A backup file holds this network's coins, encrypted with your key, so your 24 key words open it on a new phone.")
                            .font(.subheadline).foregroundStyle(QP.secondary)
                        if let backup {
                            ShareLink(item: backup) {
                                Label("Save backup file", systemImage: "externaldrive.badge.checkmark").frame(maxWidth: .infinity, minHeight: 30)
                            }
                            .qpButtonStyle(prominent: true).tint(QP.green.opacity(0.85)).controlSize(.large)
                        } else {
                            QPButton("Make backup", systemImage: "externaldrive") {
                                do { backup = try await model.backupFile() } catch { self.error = error.localizedDescription }
                            }
                        }
                        QPButton("Open a backup", systemImage: "tray.and.arrow.down", prominent: false) { restoring = true }
                    }

                    section("Key words", systemImage: "list.number") {
                        if let words {
                            WordGrid(words: words)
                            QPButton("Hide", systemImage: "eye.slash", prominent: false) { withAnimation(QP.spring) { self.words = nil } }
                        } else {
                            Text("The 24 words are your key. Anyone who sees them can sign for your coins.")
                                .font(.footnote).foregroundStyle(QP.tertiary)
                            QPButton("Show key words", systemImage: LockKind.current().symbol, prominent: false) { await reveal() }
                        }
                    }

                    SectionLabel("Connection")
                    section("Network", systemImage: "network") {
                        Picker("Network", selection: Binding(get: { model.network }, set: { n in Task { await model.switchNetwork(n); backup = nil } })) {
                            ForEach(BitcoinNetwork.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        Text(model.network.isTest
                             ? "Test coins are free, so a mistake costs nothing. Each network keeps its own coins."
                             : "Real bitcoin. The app checks main-network timestamps against block headers it verifies itself.")
                            .font(.footnote).foregroundStyle(model.network.isTest ? QP.tertiary : QP.amber)
                    }

                    section("Chain server", systemImage: "server.rack") {
                        TextField(model.network.defaultServer.absoluteString, text: $model.chainServerText)
                            .font(QP.mono(14)).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        Text("Where Q-Proof reads transactions. A public server learns which addresses you look up; use your own for privacy.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    section("Registry", systemImage: "building.columns") {
                        Toggle("Publish fingerprints", isOn: $model.settings.publishFingerprints).disabled(true)
                        Text("Sends only a 32-byte fingerprint of each receipt to the Q-Proof registry, as a second witness. Off until the registry is live.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    if let message { Notice(kind: .info, text: message) }
                    if let error { Notice(kind: .error, text: error) }
                }
                .padding(20)
                .padding(.bottom, 80)
                .animation(QP.spring, value: words)
                .animation(QP.spring, value: message)
                .animation(QP.spring, value: error)
            }
            .qpScreen()
            .navigationTitle("Key")
            .onAppear { visible = true }
            .onDisappear { visible = false }
            .sheet(item: $wordsSheet) { purpose in
                WordsSheet(purpose: purpose) { words in
                    switch purpose {
                    case .enter: try await model.enterWords(words)
                    case .wordsOnly:
                        try await model.keepKeyInWordsOnly(words)
                        keyNote = "Your key is no longer on this phone. Keep your 24 words safe."
                    case .onPhone:
                        try await model.enterWords(words)
                        try model.keepKeyOnPhone()
                        keyNote = "Your key is kept on this phone again."
                    }
                }
            }
            .wordsPrompt(active: visible && wordsSheet == nil)
            .fileImporter(isPresented: $restoring, allowedContentTypes: [.data, .item]) { result in
                guard case .success(let url) = result else { return }
                Task {
                    do {
                        let n = try await model.restoreBackup(url)
                        message = n == 0 ? "Nothing new in that backup." : "Restored \(n) coin\(n == 1 ? "" : "s")."
                    } catch {
                        self.error = error.localizedDescription
                    }
                }
            }
        }
    }

    private func section<Content: View>(_ title: String, systemImage: String, @ViewBuilder _ content: () -> Content) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                CardTitle(title, systemImage: systemImage)
                content()
            }
        }
    }

    private func reveal() async {
        let context = LAContext()
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Show your Q-Proof key words") else { return }
            let shown = try await model.keyWords()
            withAnimation(QP.spring) { words = shown }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: - Pieces shared by the cards

/// A quiet group label above a run of cards.
private struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased())
            .font(.caption.weight(.semibold)).tracking(1.2)
            .foregroundStyle(QP.tertiary)
            .padding(.leading, 6).padding(.top, 10)
    }
}

/// A card's title with its symbol.
private struct CardTitle: View {
    let title: String
    let systemImage: String
    init(_ title: String, systemImage: String) { self.title = title; self.systemImage = systemImage }
    var body: some View {
        Label {
            Text(title).font(.headline)
        } icon: {
            Image(systemName: systemImage).foregroundStyle(QP.green.opacity(0.9))
        }
    }
}

/// A small coloured dot that breathes while something is live.
private struct StatusDot: View {
    let color: Color
    var live = false
    @State private var on = false
    var body: some View {
        Circle().fill(color).frame(width: 8, height: 8)
            .shadow(color: color.opacity(0.8), radius: on ? 6 : 2)
            .scaleEffect(on ? 1.15 : 1)
            .onAppear { if live { withAnimation(.easeInOut(duration: 1.2).repeatForever()) { on = true } } }
    }
}

/// The key words, numbered, in two columns.
private struct WordGrid: View {
    let words: [String]
    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
            ForEach(Array(words.enumerated()), id: \.offset) { i, w in
                HStack(spacing: 8) {
                    Text("\(i + 1)").font(QP.mono(12)).foregroundStyle(QP.tertiary).frame(width: 22, alignment: .trailing)
                    Text(w).font(QP.mono(15, weight: .medium)).foregroundStyle(QP.text)
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 8).padding(.horizontal, 10)
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.05)))
            }
        }
        .transition(.opacity.combined(with: .scale(scale: 0.97)))
    }
}

/// What this phone can lock Q-Proof with.
struct LockKind {
    let available: Bool
    let biometry: LABiometryType

    static func current() -> LockKind {
        let context = LAContext()
        let ok = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return LockKind(available: ok, biometry: context.biometryType)
    }

    var name: String {
        switch biometry {
        case .faceID: "Face ID"
        case .touchID: "Touch ID"
        case .opticID: "Optic ID"
        default: "your passcode"
        }
    }

    var symbol: String {
        switch biometry {
        case .faceID: "faceid"
        case .touchID: "touchid"
        case .opticID: "opticid"
        default: "lock"
        }
    }
}

// MARK: - Where the key is kept

private struct KeyPlaceCard: View {
    @Environment(AppModel.self) private var model
    @Binding var wordsSheet: WordsPurpose?
    @Binding var note: String?
    @State private var error: String?

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 14) {
                CardTitle("Where your key is kept", systemImage: "key.horizontal")
                HStack(spacing: 10) {
                    PlaceTile(title: "On this phone", detail: "Signs right away", systemImage: "iphone", selected: model.keyOnPhone) {
                        choosePhone()
                    }
                    PlaceTile(title: "In my key words", detail: "Typed each time", systemImage: "text.word.spacing", selected: !model.keyOnPhone) {
                        if model.keyOnPhone { error = nil; note = nil; wordsSheet = .wordsOnly }
                    }
                }
                status
                if let note {
                    Label(note, systemImage: "checkmark.circle.fill")
                        .font(.footnote).foregroundStyle(QP.green)
                        .transition(.move(edge: .top).combined(with: .opacity))
                        .task(id: note) { try? await Task.sleep(for: .seconds(5)); withAnimation(QP.gentle) { self.note = nil } }
                }
                if let error { Notice(kind: .error, text: error) }
            }
            .animation(QP.spring, value: model.keyOnPhone)
            .animation(QP.spring, value: model.wordsEntered)
            .animation(QP.spring, value: note)
            .animation(QP.spring, value: error)
        }
    }

    @ViewBuilder private var status: some View {
        if model.keyOnPhone {
            statusRow(dot: QP.green, text: "Sealed in this phone's Keychain. Signing needs nothing more.")
        } else if model.wordsEntered {
            statusRow(dot: QP.green, live: true, text: "Key words in use. Forgotten as soon as Q-Proof leaves the screen.")
            QPButton("Forget the words now", systemImage: "eye.slash", prominent: false) { model.forgetWords() }
        } else {
            statusRow(dot: QP.amber, text: "Q-Proof asks for your 24 words when you sign, back up or pass a coin on.")
            QPButton("Enter key words", systemImage: "character.cursor.ibeam", prominent: false) { error = nil; wordsSheet = .enter }
        }
    }

    private func statusRow(dot: Color, live: Bool = false, text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            StatusDot(color: dot, live: live).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
            Text(text).font(.footnote).foregroundStyle(QP.secondary)
        }
        .transition(.opacity)
    }

    private func choosePhone() {
        guard !model.keyOnPhone else { return }
        error = nil; note = nil
        if model.wordsEntered {
            do { try model.keepKeyOnPhone(); note = "Your key is kept on this phone again." }
            catch { self.error = error.localizedDescription }
        } else {
            wordsSheet = .onPhone
        }
    }
}

/// One of the two places the key can be kept: tapping it chooses it.
private struct PlaceTile: View {
    let title: String
    let detail: String
    let systemImage: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: systemImage)
                        .font(.title3)
                        .foregroundStyle(selected ? QP.green : QP.secondary)
                        .frame(width: 42, height: 42)
                        .background(Circle().fill(selected ? QP.green.opacity(0.16) : Color.white.opacity(0.06)))
                    Spacer()
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(selected ? QP.green : QP.tertiary)
                        .contentTransition(.symbolEffect(.replace))
                }
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(QP.text).lineLimit(1).minimumScaleFactor(0.8)
                Text(detail).font(.caption).foregroundStyle(QP.secondary).lineLimit(1).minimumScaleFactor(0.8)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .qpGlass(selected ? .regular.tint(QP.green.opacity(0.14)) : .regular, in: .rect(cornerRadius: 22))
            .overlay(RoundedRectangle(cornerRadius: 22).stroke(selected ? QP.green.opacity(0.55) : Color.white.opacity(0.06), lineWidth: 1))
            .shadow(color: selected ? QP.green.opacity(0.28) : .clear, radius: 18, y: 4)
            .contentShape(.rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: selected)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: - Lock

private struct LockCard: View {
    @Environment(AppModel.self) private var model
    @State private var kind = LockKind.current()
    @State private var note: String?

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                CardTitle("Lock", systemImage: kind.symbol)
                Toggle(isOn: Binding(get: { model.settings.lockOnOpen == true }, set: { on in
                    note = nil
                    Task {
                        if !(await model.setLockOnOpen(on)) {
                            withAnimation(QP.spring) { note = "Nothing changed: \(kind.name) wasn't confirmed." }
                        }
                    }
                })) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Lock with \(kind.name)")
                        Text("Asked each time Q-Proof opens or comes back to the front.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }
                }
                .tint(QP.green)
                .disabled(!kind.available && model.settings.lockOnOpen != true)
                if !kind.available {
                    Notice(kind: .warning, text: "This iPhone has no passcode, so Q-Proof can't lock yet. Set one in Settings, under Face ID & Passcode, then come back.")
                }
                if let note { Notice(kind: .info, text: note) }
            }
            .animation(QP.spring, value: note)
            .animation(QP.spring, value: kind.available)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in kind = .current() }
    }
}

// MARK: - Q-Day

private struct QdayCard: View {
    @Environment(AppModel.self) private var model
    @State private var text = ""
    @State private var bad = false
    @FocusState private var focused: Bool

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    CardTitle("Q-Day", systemImage: "bolt.shield")
                    Spacer()
                    if model.settings.qdayHeight != nil {
                        Text("Set").font(.caption.weight(.semibold)).foregroundStyle(QP.amber)
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .qpGlass(.regular.tint(QP.amber.opacity(0.16)), in: .capsule)
                            .transition(.scale.combined(with: .opacity))
                    }
                }
                Text("The block after which Bitcoin signatures can no longer be trusted. Leave it empty until that day comes.")
                    .font(.footnote).foregroundStyle(QP.secondary)
                HStack(spacing: 10) {
                    Image(systemName: "cube").foregroundStyle(QP.tertiary)
                    TextField("No Q-Day set", text: $text)
                        .font(QP.mono(17, weight: .medium))
                        .keyboardType(.numberPad)
                        .focused($focused)
                    if !text.isEmpty {
                        Button { text = "" } label: { Image(systemName: "xmark.circle.fill") }
                            .buttonStyle(.plain).foregroundStyle(QP.tertiary)
                            .transition(.opacity)
                    }
                }
                .padding(.horizontal, 14)
                .frame(height: 52)
                .qpGlass(.regular, in: .rect(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(bad ? QP.danger.opacity(0.8) : focused ? QP.green.opacity(0.5) : .clear, lineWidth: 1))
                if bad {
                    Notice(kind: .error, text: "Only a whole block number, like 950000. The last good value is kept.")
                } else {
                    summary
                }
                if let tip = model.tipHeight, model.settings.qdayHeight != tip {
                    Button { text = String(tip); focused = false } label: {
                        Label("Use the newest block, \(tip.formatted(.number))", systemImage: "arrow.down.to.line")
                            .font(.footnote.weight(.semibold))
                    }
                    .buttonStyle(.plain).foregroundStyle(QP.green)
                }
            }
            .animation(QP.spring, value: bad)
            .animation(QP.spring, value: model.settings.qdayHeight)
            .animation(QP.spring, value: focused)
        }
        .onAppear { text = model.settings.qdayHeight.map(String.init) ?? "" }
        .onChange(of: text) { _, _ in apply() }
        .toolbar { ToolbarItemGroup(placement: .keyboard) { if focused { Spacer(); Button("Done") { focused = false } } } }
    }

    @ViewBuilder private var summary: some View {
        if let h = model.settings.qdayHeight {
            Label(line(h), systemImage: "exclamationmark.shield")
                .font(.footnote).foregroundStyle(QP.amber)
                .transition(.opacity)
        } else {
            Label("Off. Q-Proof checks as of the newest block.", systemImage: "circle.dashed")
                .font(.footnote).foregroundStyle(QP.tertiary)
                .transition(.opacity)
        }
    }

    private func line(_ h: Int) -> String {
        guard let tip = model.tipHeight else {
            return "Commitments stamped after block \(h.formatted(.number)) don't count, and on the main network neither do coins funded after it."
        }
        if h == tip {
            return "Commitments stamped after block \(h.formatted(.number)), the newest one, don't count."
        }
        if h < tip {
            return "Commitments stamped after block \(h.formatted(.number)) don't count. That block was \((tip - h).formatted(.number)) blocks ago, about \(approx(tip - h))."
        }
        return "Block \(h.formatted(.number)) is about \(approx(h - tip)) away. Until then nothing changes."
    }

    /// Empty clears the Q-Day; anything else must be a block height.
    private func apply() {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.isEmpty { model.settings.qdayHeight = nil; bad = false; return }
        if let h = Int(t), h >= 0, h <= 10_000_000 { model.settings.qdayHeight = h; bad = false } else { bad = true }
    }
}

/// Roughly how long a number of blocks takes, at ten minutes a block.
func approx(_ blocks: Int) -> String {
    let minutes = blocks * 10
    switch minutes {
    case ..<120: return "\(max(minutes, 10)) minutes"
    case ..<(48 * 60): return "\(minutes / 60) hours"
    case ..<(60 * 24 * 60): return "\(minutes / (24 * 60)) days"
    case ..<(24 * 30 * 24 * 60): return "\(minutes / (30 * 24 * 60)) months"
    default: return "\(minutes / (365 * 24 * 60)) years"
    }
}

// MARK: - The key words sheet

enum WordsPurpose: String, Identifiable {
    case enter, wordsOnly, onPhone
    var id: String { rawValue }
}

/// The 24 key words, typed in: to use the key this session, to stop keeping it on the phone, or to keep it here again.
/// The count fills as they're typed, and at 24 the words are checked before the button wakes up.
struct WordsSheet: View {
    let purpose: WordsPurpose
    let action: (String) async throws -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    @State private var error: String?
    @State private var check = Check.typing
    @State private var failed = 0

    enum Check: Equatable { case typing, checking, valid, invalid, tooMany }

    private var list: [String] { words.lowercased().split(whereSeparator: { $0.isWhitespace || $0 == "," }).map(String.init) }
    private var cleaned: String { list.joined(separator: " ") }
    private var accent: Color { purpose == .wordsOnly ? QP.amber : QP.green }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Image(systemName: icon)
                        .font(.system(size: 30, weight: .semibold))
                        .foregroundStyle(accent)
                        .frame(width: 68, height: 68)
                        .qpGlass(.regular.tint(accent.opacity(0.16)), in: .circle)
                        .shadow(color: accent.opacity(0.35), radius: 24)
                    Heading(title: title, subtitle: subtitle)
                    if purpose == .wordsOnly {
                        Notice(kind: .warning, text: "Your key will be removed from this phone. Without your 24 words, no one can sign for your coins, including you.")
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        ZStack(alignment: .topLeading) {
                            if words.isEmpty {
                                Text("word1 word2 word3 …").font(QP.mono(16)).foregroundStyle(QP.tertiary)
                                    .padding(.top, 8).padding(.leading, 5).allowsHitTesting(false)
                            }
                            TextEditor(text: $words)
                                .font(QP.mono(16))
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .scrollContentBackground(.hidden)
                        }
                        .frame(minHeight: 170)
                        .padding(12)
                        .qpGlass(.regular, in: .rect(cornerRadius: 22))
                        .overlay(RoundedRectangle(cornerRadius: 22).stroke(edge, lineWidth: 1))
                        WordMeter(count: list.count, check: check)
                        HStack {
                            checkLine
                            Spacer()
                            PasteButton(payloadType: String.self) { strings in
                                if let s = strings.first { Task { @MainActor in words = s } }
                            }
                            .buttonBorderShape(.capsule)
                            .labelStyle(.titleAndIcon)
                            .tint(Color.white.opacity(0.12))
                            .controlSize(.small)
                        }
                    }
                    if let error { Notice(kind: .error, text: error) }
                    QPButton(button, systemImage: purpose == .wordsOnly ? "key.slash" : "checkmark") {
                        do { try await action(cleaned); dismiss() }
                        catch { failed += 1; withAnimation(QP.spring) { self.error = error.localizedDescription } }
                    }
                    .disabled(check != .valid)
                    .opacity(check == .valid ? 1 : 0.45)
                }
                .padding(24)
                .animation(QP.spring, value: check)
                .animation(QP.spring, value: error)
            }
            .qpScreen()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .sensoryFeedback(.success, trigger: check == .valid)
            .sensoryFeedback(.error, trigger: failed)
            .task(id: cleaned) { await runCheck() }
        }
    }

    private var edge: Color {
        switch check {
        case .valid: QP.green.opacity(0.6)
        case .invalid, .tooMany: QP.amber.opacity(0.6)
        default: .clear
        }
    }

    @ViewBuilder private var checkLine: some View {
        switch check {
        case .typing:
            Text("\(list.count) of 24 words").font(.footnote.monospacedDigit()).foregroundStyle(QP.tertiary)
                .contentTransition(.numericText())
        case .checking:
            HStack(spacing: 6) { ProgressView().controlSize(.mini); Text("Checking…") }.font(.footnote).foregroundStyle(QP.secondary)
        case .valid:
            Label("Valid key words", systemImage: "checkmark.seal.fill").font(.footnote.weight(.semibold)).foregroundStyle(QP.green)
        case .invalid:
            Label("These words don't add up. Check the spelling and the order.", systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(QP.amber)
        case .tooMany:
            Label("That's \(list.count) words. A key has exactly 24.", systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(QP.amber)
        }
    }

    private func runCheck() async {
        error = nil
        let n = list.count
        if n < 24 { check = .typing; return }
        if n > 24 { check = .tooMany; return }
        check = .checking
        try? await Task.sleep(for: .milliseconds(150))
        if Task.isCancelled { return }
        check = await model.wordsAreValid(cleaned) ? .valid : .invalid
    }

    private var icon: String {
        switch purpose {
        case .enter: "key.horizontal"
        case .wordsOnly: "text.word.spacing"
        case .onPhone: "iphone.gen3"
        }
    }
}

/// 24 small bars that fill as words are typed, green once the words check out.
private struct WordMeter: View {
    let count: Int
    let check: WordsSheet.Check

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<24, id: \.self) { i in
                Capsule()
                    .fill(i < count ? fill : Color.white.opacity(0.08))
                    .frame(height: 5)
            }
        }
        .shadow(color: check == .valid ? QP.green.opacity(0.6) : .clear, radius: 8)
        .animation(QP.spring, value: count)
        .animation(QP.spring, value: check)
    }

    private var fill: Color {
        switch check {
        case .valid: QP.green
        case .invalid, .tooMany: QP.amber
        default: QP.green.opacity(0.55)
        }
    }
}

private extension WordsSheet {
    var title: String {
        switch purpose {
        case .enter: "Enter your key words"
        case .wordsOnly: "Keep your key in your words"
        case .onPhone: "Keep your key on this phone"
        }
    }
    var subtitle: String {
        switch purpose {
        case .enter: "Your key isn't kept on this phone. The words are used until Q-Proof leaves the screen."
        case .wordsOnly: "Type your 24 words once to show you have them. Then the key leaves this phone."
        case .onPhone: "Type your 24 words once. Q-Proof then keeps the key in this phone's Keychain."
        }
    }
    var button: String {
        switch purpose {
        case .enter: "Use these words"
        case .wordsOnly: "Remove the key from this phone"
        case .onPhone: "Keep the key here"
        }
    }
}

/// Asks for the key words where the person is, when something needed the key and they weren't entered.
private struct WordsPromptHost: ViewModifier {
    @Environment(AppModel.self) private var model
    let active: Bool

    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { active && model.wordsPrompt }, set: { if !$0 { model.wordsPrompt = false } })) {
            WordsSheet(purpose: .enter) { try await model.enterWords($0) }
        }
    }
}

extension View {
    /// Shows the key-words sheet from this view when Q-Proof needs the words. Use it on the view in front.
    func wordsPrompt(active: Bool = true) -> some View { modifier(WordsPromptHost(active: active)) }
}
