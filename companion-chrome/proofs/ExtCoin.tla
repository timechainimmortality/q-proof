---------------------------- MODULE ExtCoin ----------------------------
(* One coin in the browser extension: key custody (cold/hot), the words in
   memory, and the status the home screen shows, against crashes (the browser
   can stop the extension at any moment) and the timestamp's life cycle.
   DESIGN = "reviewed" is the reviewed design; "drawn" is the first drawing. *)
EXTENDS Naturals
CONSTANTS DESIGN, BIG          \* BIG: the coin is over the hot limit
VARIABLES words,   \* Q-Proof words held in memory
          hotkey,  \* coin's shadow key stored in the browser
          consent, \* user typed the risk sentence for this coin
          job,     \* "none" | "signed" (approval in memory) | "saved" (persisted) | "sent" | "anchored"
          shown,   \* what the home screen says: "none" | "pending" | "qproof"
          told     \* the user was told they may close the window
vars == <<words, hotkey, consent, job, shown, told>>

Init == words = FALSE /\ hotkey = FALSE /\ consent = FALSE /\ job = "none"
        /\ shown = "none" /\ told = FALSE

EnterWords == words' = TRUE /\ UNCHANGED <<hotkey, consent, job, shown, told>>
Lock       == words' = FALSE /\ UNCHANGED <<hotkey, consent, job, shown, told>>

TypeSentence == consent' = TRUE /\ UNCHANGED <<words, hotkey, job, shown, told>>

MakeHot == /\ words /\ ~hotkey
           /\ IF DESIGN = "reviewed" THEN consent /\ ~BIG ELSE TRUE
           /\ hotkey' = TRUE /\ UNCHANGED <<words, consent, job, shown, told>>

\* hot to cold: the reviewed design asks first, then deletes; the drawing deletes on a tap
MakeCold == /\ hotkey /\ hotkey' = FALSE /\ consent' = FALSE /\ UNCHANGED <<words, job, shown, told>>

\* the wallet's approval comes back
Approve == /\ job = "none" /\ words
           /\ job' = "signed"
           /\ shown' = IF DESIGN = "reviewed" THEN "pending" ELSE "qproof"
           /\ told' = (DESIGN = "drawn")
           /\ UNCHANGED <<words, hotkey, consent>>
\* reviewed design: persist before telling the user they may close
Persist == /\ job = "signed"
           /\ job' = "saved"
           /\ told' = TRUE
           /\ UNCHANGED <<words, hotkey, consent, shown>>
Send    == /\ \/ job = "saved"
              \/ DESIGN = "drawn" /\ job = "signed"
           /\ job' = "sent"
           /\ UNCHANGED <<words, hotkey, consent, shown, told>>
Anchor  == /\ job = "sent"
           /\ job' = "anchored"
           /\ shown' = "qproof"
           /\ UNCHANGED <<words, hotkey, consent, told>>
\* the browser stops the extension: memory is lost, storage is kept
Crash   == /\ words' = FALSE
           /\ job' = IF job = "signed" THEN "none" ELSE job
           /\ UNCHANGED <<hotkey, consent, shown, told>>

Next == EnterWords \/ Lock \/ TypeSentence \/ MakeHot \/ MakeCold
        \/ Approve \/ Persist \/ Send \/ Anchor \/ Crash
Spec == Init /\ [][Next]_vars

(* Properties *)
HotOnlyWithConsent == hotkey => consent
HotNeverBig        == hotkey => ~BIG
QProofOnlyAnchored == shown = "qproof" => job = "anchored"
\* if the user was told they may close, the approval survives a crash
ToldMeansSaved     == told => job # "none"
=============================================================================
