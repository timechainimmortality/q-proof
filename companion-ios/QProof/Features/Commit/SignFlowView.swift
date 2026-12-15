import SwiftUI

/// Committing a coin, in three steps: sign one line in your wallet, paste the signature back, stamp.
/// The only moment the user leaves the app is step 1, and they come back with one string.
struct SignFlowView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let coinID: String

    @State private var step = 0
    @State private var prepared: Engine.Prepared?
    @State private var signature = ""
    @State private var error: String?
    @State private var wallet: WalletKind = .sparrow
    @State private var showQR = false
    @State private var copied = false
    @State private var stampDone = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    StepDots(count: 3, current: step)
                    Group {
                        switch step {
                        case 0: signStep
                        case 1: pasteStep
                        default: stampStep
                        }
                    }
                    .transition(.asymmetric(insertion: .move(edge: .trailing).combined(with: .opacity),
                                            removal: .move(edge: .leading).combined(with: .opacity)))
                    if let error { Notice(kind: .error, text: error) }
                }
                .padding(24)
                .animation(QP.spring, value: step)
                .animation(QP.spring, value: error)
            }
            .qpScreen(glow: step == 2 ? 1.6 : 0.9)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(step == 2 ? "Done" : "Cancel", systemImage: step == 2 ? "checkmark" : "xmark") { dismiss() }
                }
            }
            // Runs again once the key words are entered, when the key isn't kept on this phone.
            .task(id: model.wordsEntered) {
                guard prepared == nil, let coin = model.coin(coinID) else { return }
                error = nil
                do { prepared = try await model.prepare(coin) } catch { self.error = error.localizedDescription }
            }
        }
        .wordsPrompt()
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(step == 1 && !signature.isEmpty)
    }

    // MARK: Step 1

    private var signStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            Heading(title: "Sign this line", subtitle: "In your wallet, choose Sign message, pick the address below and sign this exact line.")
            if let prepared {
                GlassCard(glow: true) {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(prepared.line)
                            .font(QP.mono(15, weight: .medium))
                            .foregroundStyle(QP.text)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                        Divider().overlay(QP.hairline)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Sign with address").font(.caption).foregroundStyle(QP.tertiary)
                            Text(prepared.claim.address).font(QP.mono(13)).foregroundStyle(QP.secondary).textSelection(.enabled)
                        }
                    }
                }
                QPGlassContainer(spacing: 12) {
                    HStack(spacing: 12) {
                        Button {
                            UIPasteboard.general.string = prepared.line
                            withAnimation(QP.spring) { copied = true }
                        } label: {
                            Label(copied ? "Copied" : "Copy line", systemImage: copied ? "checkmark" : "doc.on.doc")
                                .frame(maxWidth: .infinity, minHeight: 30)
                                .contentTransition(.symbolEffect(.replace))
                        }
                        .qpButtonStyle(prominent: false)
                        Button { showQR.toggle() } label: {
                            Label("QR", systemImage: "qrcode").frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .qpButtonStyle(prominent: false)
                        ShareLink(item: prepared.line) {
                            Label("File", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 30)
                        }
                        .qpButtonStyle(prominent: false)
                    }
                    .controlSize(.large)
                }
                if showQR {
                    QRCode(text: prepared.line).frame(maxWidth: 240).frame(maxWidth: .infinity)
                        .transition(.scale(scale: 0.9).combined(with: .opacity))
                }
                Text(prepared.note).font(.footnote).foregroundStyle(QP.tertiary)
                    .fixedSize(horizontal: false, vertical: true)
                if model.network.isTest {
                    Notice(kind: .info, text: "This coin is on \(model.network.title). Open your wallet on \(model.network.title) too; in Sparrow that's Tools → Restart In → \(model.network == .signet ? "Signet" : "Testnet4").")
                }
                walletHelp
                QPButton("I've signed it", systemImage: "arrow.right") { step = 1 }
            } else if error == nil {
                HStack { Spacer(); ProgressView().tint(QP.green); Spacer() }
            }
        }
    }

    private var walletHelp: some View {
        GlassCard(padding: 16) {
            VStack(alignment: .leading, spacing: 12) {
                Picker("Wallet", selection: $wallet) {
                    ForEach(WalletKind.allCases) { Text($0.name).tag($0) }
                }
                .pickerStyle(.menu)
                .tint(QP.text)
                Text(wallet.help).font(.subheadline).foregroundStyle(QP.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .id(wallet)
                    .transition(.opacity)
            }
            .animation(QP.spring, value: wallet)
        }
    }

    // MARK: Step 2

    private var pasteStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            Heading(title: "Paste the signature", subtitle: "Your wallet shows it after signing. It's a long line of letters and numbers.")
            TextEditor(text: $signature)
                .font(QP.mono(14))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .scrollContentBackground(.hidden)
                .frame(minHeight: 120)
                .padding(12)
                .qpGlass(.regular, in: .rect(cornerRadius: 22))
                .overlay(alignment: .bottomTrailing) {
                    PasteButton(payloadType: String.self) { strings in signature = strings.first ?? "" }
                        .labelStyle(.iconOnly).buttonBorderShape(.circle).padding(10)
                }
            QPButton("Check signature", systemImage: "checkmark.shield") { await check() }
                .disabled(signature.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("Back to the line") { step = 0 }.font(.subheadline).foregroundStyle(QP.secondary)
        }
    }

    private func check() async {
        guard let prepared, let coin = model.coin(coinID) else { return }
        error = nil
        do {
            try await model.finish(coin, prepared: prepared, signature: signature)
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            step = 2
            do { try await model.stamp(coinID) } catch { self.error = "No timestamp calendar answered. Q-Proof will try again next time you open the app." }
            withAnimation(QP.spring) { stampDone = true }
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            self.error = error.localizedDescription
        }
    }

    // MARK: Step 3

    private var stampStep: some View {
        VStack(alignment: .leading, spacing: 22) {
            Heading(title: stampDone ? "Receipt stamped" : "Stamping…",
                    subtitle: "Your receipt is on this phone. Its fingerprint, and nothing else, went to public timestamp calendars, which put it into a Bitcoin block.")
            HStack {
                Spacer()
                ZStack {
                    Circle().fill(QP.green.opacity(0.12)).frame(width: 150, height: 150)
                        .phaseAnimator([0.9, 1.1]) { c, s in c.scaleEffect(s) } animation: { _ in .easeInOut(duration: 1.6) }
                    Image(systemName: stampDone ? "clock.badge.checkmark.fill" : "clock.arrow.2.circlepath")
                        .font(.system(size: 54, weight: .light))
                        .foregroundStyle(QP.green)
                        .shadow(color: QP.green.opacity(0.7), radius: 20)
                        .contentTransition(.symbolEffect(.replace))
                }
                Spacer()
            }
            .padding(.vertical, 8)
            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Usually a few hours until the block", systemImage: "hourglass").foregroundStyle(QP.secondary)
                    Label("Don't spend this coin until it says Protected", systemImage: "exclamationmark.triangle").foregroundStyle(QP.amber)
                    Label("Back up your receipts in Key → Backup", systemImage: "externaldrive.badge.checkmark").foregroundStyle(QP.secondary)
                }
                .font(.subheadline)
            }
            QPButton("Done", systemImage: "checkmark") { dismiss() }
        }
    }
}

/// Short, wallet-specific directions for step 1. Kept here so the copy is easy to review in one place.
enum WalletKind: String, CaseIterable, Identifiable {
    case sparrow, electrum, coldcard, bluewallet, trezor, other
    var id: String { rawValue }
    var name: String {
        switch self {
        case .sparrow: return "Sparrow"
        case .electrum: return "Electrum"
        case .coldcard: return "Coldcard"
        case .bluewallet: return "BlueWallet"
        case .trezor: return "Trezor or BitBox"
        case .other: return "Another wallet"
        }
    }
    var help: String {
        switch self {
        case .sparrow: return "Tools → Sign/Verify Message. Paste the address and the line, press Sign, then copy the signature. Works with Ledger, Trezor, Jade and Keystone connected to Sparrow."
        case .electrum: return "Tools → Sign/Verify Message. Paste the address and the line, press Sign, then copy the signature."
        case .coldcard: return "Easiest through Sparrow with the Coldcard connected. Signing on the Coldcard itself (SD card, NFC or QR on a Q) also works; make sure it signs with the address shown here, not its default one."
        case .bluewallet: return "Open the wallet → the coin's address → Sign/Verify. Paste the line, sign, and copy the signature."
        case .trezor: return "In Trezor Suite or the BitBox app, open Sign message, choose the address, paste the line and sign."
        case .other: return "Look for \"Sign message\" in your wallet. Choose the address shown here, paste the line exactly, and copy the signature it gives you."
        }
    }
}
