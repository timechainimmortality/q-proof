import LocalAuthentication
import SwiftUI

/// The Q-Proof key: the code people send protection to, the backup, and the few settings there are.
struct KeyView: View {
    @Environment(AppModel.self) private var model
    @State private var words: [String]?
    @State private var backup: URL?
    @State private var restoring = false
    @State private var message: String?
    @State private var error: String?
    @State private var wordsSheet: WordsPurpose?
    @State private var qdayText = ""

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

                    section("Backup") {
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

                    section("Key words") {
                        if let words {
                            Text(words.enumerated().map { "\($0.offset + 1). \($0.element)" }.joined(separator: "   "))
                                .font(QP.mono(14)).foregroundStyle(QP.text)
                            QPButton("Hide", prominent: false) { withAnimation { self.words = nil } }
                        } else {
                            QPButton("Show key words", systemImage: "faceid", prominent: false) { await reveal() }
                        }
                    }

                    section("Where your key is kept") {
                        Picker("Key", selection: Binding(get: { model.keyOnPhone }, set: { onPhone in
                            if onPhone { do { try model.keepKeyOnPhone() } catch { self.error = error.localizedDescription } }
                            else { wordsSheet = .wordsOnly }
                        })) {
                            Text("On this phone").tag(true)
                            Text("In my key words").tag(false)
                        }
                        .pickerStyle(.segmented)
                        if model.keyOnPhone {
                            Text("Your key stays in this phone's Keychain, so signing needs nothing more. Choose key words to keep it off the phone: you'll type the 24 words each time you sign.")
                                .font(.footnote).foregroundStyle(QP.tertiary)
                        } else if model.wordsEntered {
                            Text("Your key words are in use until Q-Proof goes to the background. Choose \"On this phone\" to keep the key here again.")
                                .font(.footnote).foregroundStyle(QP.tertiary)
                            QPButton("Forget the words now", prominent: false) { model.forgetWords() }
                        } else {
                            Text("Your key isn't kept on this phone. Enter your 24 key words to sign, make a backup or pass coins on.")
                                .font(.footnote).foregroundStyle(QP.tertiary)
                            QPButton("Enter key words", systemImage: "character.cursor.ibeam") { wordsSheet = .enter }
                        }
                    }

                    section("Q-Day") {
                        TextField("Block height (optional)", text: $qdayText)
                            .font(QP.mono(14)).keyboardType(.numberPad)
                            .onSubmit { applyQday() }
                            .onChange(of: qdayText) { _, _ in applyQday() }
                        Text(model.settings.qdayHeight.map { "Commitments timestamped after block \($0) don't count, and on the main network neither do coins funded after it." }
                             ?? "Set the block height after which you no longer trust Bitcoin signatures. Until then, Q-Proof checks as of the newest block.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    section("Lock") {
                        Toggle("Ask for Face ID or the passcode when Q-Proof opens",
                               isOn: Binding(get: { model.settings.lockOnOpen == true }, set: { on in Task { await model.setLockOnOpen(on) } }))
                    }

                    section("Network") {
                        Picker("Network", selection: Binding(get: { model.network }, set: { n in Task { await model.switchNetwork(n); backup = nil } })) {
                            ForEach(BitcoinNetwork.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        Text(model.network.isTest
                             ? "Test coins are free, so a mistake costs nothing. Each network keeps its own coins."
                             : "Real bitcoin. The app checks main-network timestamps against block headers it verifies itself.")
                            .font(.footnote).foregroundStyle(model.network.isTest ? QP.tertiary : QP.amber)
                    }

                    section("Chain server") {
                        TextField(model.network.defaultServer.absoluteString, text: $model.chainServerText)
                            .font(QP.mono(14)).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        Text("Where Q-Proof reads transactions. A public server learns which addresses you look up; use your own for privacy.")
                            .font(.footnote).foregroundStyle(QP.tertiary)
                    }

                    section("Registry") {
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
            }
            .qpScreen()
            .navigationTitle("Key")
            .onAppear { qdayText = model.settings.qdayHeight.map(String.init) ?? "" }
            .sheet(item: $wordsSheet) { purpose in
                WordsSheet(purpose: purpose) { words in
                    switch purpose {
                    case .enter: try await model.enterWords(words)
                    case .wordsOnly: try await model.keepKeyInWordsOnly(words)
                    }
                }
            }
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

    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                Text(title).font(.headline)
                content()
            }
        }
    }

    /// Empty clears the Q-Day; anything else must be a block height.
    private func applyQday() {
        let t = qdayText.trimmingCharacters(in: .whitespaces)
        if t.isEmpty { model.settings.qdayHeight = nil; return }
        if let h = Int(t), h >= 0, h <= 10_000_000 { model.settings.qdayHeight = h }
    }

    private func reveal() async {
        let context = LAContext()
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Show your Q-Proof key words") else { return }
            words = try await model.keyWords()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

enum WordsPurpose: String, Identifiable {
    case enter, wordsOnly
    var id: String { rawValue }
}

/// The 24 key words, typed in: to use the key this session, or to stop keeping it on the phone.
struct WordsSheet: View {
    let purpose: WordsPurpose
    let action: (String) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Heading(title: purpose == .enter ? "Enter your key words" : "Keep your key in your words",
                            subtitle: "Type your 24 Q-Proof key words, separated by spaces.")
                    if purpose == .wordsOnly {
                        Notice(kind: .warning, text: "Your key will be removed from this phone. Without your 24 words, no one can sign for your coins, including you.")
                    }
                    TextEditor(text: $words)
                        .font(QP.mono(16))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 180)
                        .padding(12)
                        .qpGlass(.regular, in: .rect(cornerRadius: 22))
                    if let error { Notice(kind: .error, text: error) }
                    QPButton(purpose == .enter ? "Use these words" : "Remove the key from this phone") {
                        do { try await action(words); dismiss() }
                        catch { withAnimation { self.error = error.localizedDescription } }
                    }
                }
                .padding(24)
            }
            .qpScreen()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}
