---- MODULE AppRestamp ----
\* A coin's timestamp: submitted, put in a block (or lost by a calendar), the block possibly
\* replaced by a reorganization, the app checking and, after K blocks with no confirmation, stamping again.
EXTENDS Naturals, Sequences
CONSTANTS K, MaxTip, MaxStamps
VARIABLES tip, stamps, verified
\* stamps: sequence of [h |-> height or 0 (none yet), live |-> TRUE if its block is in the chain]
vars == <<tip, stamps, verified>>
Init == tip = 1 /\ stamps = << [h |-> 0, live |-> FALSE, at |-> 1] >> /\ verified = FALSE
Cur == stamps[Len(stamps)]
Mine == tip < MaxTip /\ tip' = tip + 1 /\ UNCHANGED <<stamps, verified>>
\* a calendar puts the current stamp in the next block (or never does: no step)
Anchor == Cur.h = 0 /\ tip < MaxTip /\ stamps' = [stamps EXCEPT ![Len(stamps)] = [h |-> tip + 1, live |-> TRUE, at |-> Cur.at]] /\ tip' = tip + 1 /\ UNCHANGED <<verified>>
\* a reorganization drops the block of any stamp (the app's view goes stale until rechecked)
Reorg(i) == stamps[i].live /\ stamps' = [stamps EXCEPT ![i].live = FALSE] /\ UNCHANGED <<tip, verified>>
\* the app checks: verified exactly when some stamp's block is in the chain K deep
Deep(s) == s.live /\ tip >= s.h + K
Check == verified' = (\E i \in 1..Len(stamps) : Deep(stamps[i])) /\ UNCHANGED <<tip, stamps>>
\* stamp again: no stamp confirmed, and the current one either never got a block for K blocks or its block is K old and gone
Lost == ~(\E i \in 1..Len(stamps) : Deep(stamps[i])) /\ ((Cur.h = 0 /\ tip >= Cur.at + K) \/ (Cur.h # 0 /\ ~Cur.live /\ tip >= Cur.h + K) \/ (Cur.h # 0 /\ tip >= Cur.h + K /\ ~Cur.live))
Restamp == Lost /\ Len(stamps) < MaxStamps /\ stamps' = Append(stamps, [h |-> 0, live |-> FALSE, at |-> tip]) /\ UNCHANGED <<tip, verified>>
Next == Mine \/ Anchor \/ Check \/ Restamp \/ \E i \in 1..Len(stamps) : Reorg(i)
Spec == Init /\ [][Next]_vars /\ WF_vars(Check) /\ WF_vars(Restamp)
\* the code checks every kept proof (current and earlier) on each pass, as Deep ranges over all stamps here,
\* and stops at MaxStamps requests (RESTAMP_MAX)
TypeOK == /\ tip \in 1..MaxTip /\ Len(stamps) \in 1..MaxStamps /\ verified \in BOOLEAN
KeepsEarlier == [][Len(stamps') >= Len(stamps) /\ \A i \in 1..Len(stamps) : stamps'[i].h = stamps[i].h \/ stamps[i].h = 0]_vars
\* the app never stamps again while a stamp is confirmed
NoNeedlessRestamp == [][Restamp => ~\E i \in 1..Len(stamps) : Deep(stamps[i])]_vars
\* liveness: a lost timestamp is always followed by a new one (unless the bound on stamps is reached)
Recovers == [](Lost /\ Len(stamps) < MaxStamps => <>(Len(stamps) > 1 \/ ~Lost))
====
