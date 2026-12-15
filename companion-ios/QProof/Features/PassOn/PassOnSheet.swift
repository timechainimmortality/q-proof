import SwiftUI

/// After a committed coin is spent in the user's wallet: say which outputs were change and which went to a
/// Q-Proof user, then sign one custody proof and send it to the recipient. The proof travels person to
/// person; nothing is uploaded.
struct PassOnSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let coinID: String

    enum Role: String, CaseIterable, Identifiable { case recipient, change, none
        var id: String { rawValue }
        var label: String { self == .recipient ? "Recipient" : self == .change ? "My change" : "Not Q-Proof" }
    }

    @State private var spend: AppModel.Spend?
    @State private var roles: [Int: Role] = [:]
    @State private var keys: [Int: String] = [:]
    @State private var handover: AppModel.Handover?
    @State private var part = 0
    @State private var error: String?

    /// A coin already passed on shares the proof it handed over; there is nothing to mark again.
    private var resend: Bool { model.coin(coinID)?.custodyBundle != nil && !resendUnavailable }
    /// Set when no consistent stored proof can be shared again; the usual marking step follows instead.
    @State private var resendUnavailable = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if resend {
                        Heading(title: "Share custody proof")
                    } else {
                        Heading(title: "Pass on protection",
                                subtitle: "Your coin was spent. Mark where each part went; Q-Proof signs a proof the recipient can check.")
                    }
                    if let spend, !(resend && handover == nil && error == nil) {
                        if !resend { ForEach(spend.info.outputs) { out in outputCard(out) } }
                        if let error { Notice(kind: .error, text: error) }
                        if let handover {
                            GlassCard(glow: true) {
                                VStack(alignment: .leading, spacing: 12) {
                                    Label("Custody proof signed", systemImage: "checkmark.seal.fill").font(.headline).foregroundStyle(QP.green)
                                    Text("Send this file to the recipient, or let them scan the codes. They open it in Q-Proof → Verify.").foregroundStyle(QP.secondary)
                                    ShareLink(item: handover.file) {
                                        Label("Send proof", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 32)
                                    }
                                    .qpButtonStyle(prominent: true).tint(QP.green.opacity(0.85)).controlSize(.large)
                                    if !handover.qrParts.isEmpty {
                                        QRCode(text: handover.qrParts[part % handover.qrParts.count]).frame(maxWidth: 260).frame(maxWidth: .infinity)
                                            .contentTransition(.opacity)
                                        if handover.qrParts.count > 1 {
                                            Text("Part \(part % handover.qrParts.count + 1) of \(handover.qrParts.count). The codes cycle; hold the phone steady until every part is read.")
                                                .font(.footnote).foregroundStyle(QP.tertiary).frame(maxWidth: .infinity)
                                                .multilineTextAlignment(.center)
                                        }
                                    }
                                }
                            }
                            .transition(.scale(scale: 0.96).combined(with: .opacity))
                            .task(id: handover.qrParts.count) {
                                guard handover.qrParts.count > 1 else { return }
                                while !Task.isCancelled {
                                    try? await Task.sleep(for: .milliseconds(900))
                                    withAnimation(.easeInOut(duration: 0.2)) { part += 1 }
                                }
                            }
                        } else if !resend {
                            QPButton("Sign custody proof", systemImage: "signature") { await sign(spend) }
                        }
                    } else if error == nil {
                        HStack { Spacer(); ProgressView().tint(QP.green); Spacer() }.padding(.top, 30)
                    } else if let error {
                        Notice(kind: .error, text: error)
                    }
                }
                .padding(24)
                .animation(QP.spring, value: handover == nil)
            }
            .qpScreen()
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .task { await load() }
        }
        .wordsPrompt()
    }

    private func load() async {
        guard spend == nil, let coin = model.coin(coinID) else { return }
        let again = resend
        do {
            let s = try await model.spend(of: coin)
            spend = s
            // Shares only the stored proof; it never signs.
            if again {
                if let h = try await model.resend(coin, spend: s) { handover = h } else { resendUnavailable = true }
            }
        } catch { self.error = error.localizedDescription }
    }

    private func outputCard(_ out: Engine.TxOutput) -> some View {
        let role = Binding(get: { roles[out.vout] ?? .none }, set: { roles[out.vout] = $0 })
        let key = Binding(get: { keys[out.vout] ?? "" }, set: { keys[out.vout] = $0 })
        return GlassCard(padding: 16) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(out.valueSats.sats).font(.headline)
                    Spacer()
                    Text(out.address?.middleShortened(6) ?? "—").font(QP.mono(12)).foregroundStyle(QP.tertiary)
                }
                Picker("Where it went", selection: role) {
                    ForEach(Role.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                if role.wrappedValue == .recipient {
                    HStack {
                        TextField("Recipient's key code (key_…)", text: key)
                            .font(QP.mono(13)).textInputAutocapitalization(.never).autocorrectionDisabled()
                        PasteButton(payloadType: String.self) { s in key.wrappedValue = s.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
                            .labelStyle(.iconOnly).buttonBorderShape(.circle)
                    }
                    .padding(12)
                    .qpGlass(.regular, in: .rect(cornerRadius: 16))
                    .transition(.opacity)
                }
            }
            .animation(QP.spring, value: role.wrappedValue)
        }
    }

    private func sign(_ spend: AppModel.Spend) async {
        guard let coin = model.coin(coinID), let me = model.identity else { return }
        var recipients: [Int: String] = [:]
        for (vout, role) in roles {
            switch role {
            case .change: recipients[vout] = me.keyId
            case .recipient:
                let k = (keys[vout] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard k.range(of: "^key_[a-f0-9]{96}$", options: .regularExpression) != nil else {
                    error = "Output \(vout + 1) needs the recipient's key code. They find it in Q-Proof → Key."
                    return
                }
                recipients[vout] = k
            case .none: break
            }
        }
        error = nil
        do { handover = try await model.passOn(coin, spend: spend, recipients: recipients) } catch { self.error = error.localizedDescription }
    }
}
