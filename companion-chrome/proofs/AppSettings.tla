---------------------------- MODULE AppSettings ----------------------------
(* Settings across windows (a tester's test 10, item 3). Each window shows Settings from the values it last read
   (base) and holds what is on its screen (view); a box the person is typing in is a draft. A save writes only
   the settings changed since the last read (mergeSettingsRecord), then notices go to the other windows. A notice
   redraws a window, except that a redraw never replaces a box being typed in (softRender). *)
EXTENDS Naturals, FiniteSets

CONSTANTS Windows, Keys, Vals, Merge

VARIABLES disk, base, view, draft, notice, last, typed

vars == <<disk, base, view, draft, notice, last, typed>>
V0 == CHOOSE v \in Vals : TRUE
Init == /\ disk = [k \in Keys |-> V0]
        /\ base = [w \in Windows |-> [k \in Keys |-> V0]]
        /\ view = [w \in Windows |-> [k \in Keys |-> V0]]
        /\ draft = [w \in Windows |-> {}]
        /\ notice = [w \in Windows |-> FALSE]
        /\ last = [k \in Keys |-> V0]          \* ghost: the value the latest save set for each setting
        /\ typed = [w \in Windows |-> [k \in Keys |-> V0]]   \* ghost: what the person last typed in each box

(* the person changes a setting on w's screen (typing, or a choice) *)
Edit(w, k, v) == /\ view' = [view EXCEPT ![w][k] = v] /\ draft' = [draft EXCEPT ![w] = @ \cup {k}]
                 /\ typed' = [typed EXCEPT ![w][k] = v]
                 /\ UNCHANGED <<disk, base, notice, last>>

(* Save in w: under the lock, write w's changes over what is stored *)
Save(w) == LET changed == {k \in Keys : view[w][k] # base[w][k]}
               next == IF Merge THEN [k \in Keys |-> IF k \in changed THEN view[w][k] ELSE disk[k]] ELSE view[w]
           IN /\ disk' = next
              /\ base' = [base EXCEPT ![w] = next] /\ view' = [view EXCEPT ![w] = next]
              /\ draft' = [draft EXCEPT ![w] = {}]
              /\ notice' = [v \in Windows |-> IF v = w THEN notice[w] ELSE TRUE]
              /\ last' = [k \in Keys |-> IF k \in changed THEN view[w][k] ELSE last[k]]
              /\ UNCHANGED typed

(* a notice reaches w: it takes what is stored, except in a box being typed in *)
Pull(w) == /\ notice[w]
           /\ base' = [base EXCEPT ![w] = disk]
           /\ view' = [view EXCEPT ![w] = [k \in Keys |-> IF k \in draft[w] THEN view[w][k] ELSE disk[k]]]
           /\ notice' = [notice EXCEPT ![w] = FALSE]
           /\ UNCHANGED <<disk, draft, last, typed>>

Next == \E w \in Windows : Save(w) \/ Pull(w) \/ (\E k \in Keys, v \in Vals : Edit(w, k, v))
Spec == Init /\ [][Next]_vars

(* no save undoes another window's: each stored setting is the one its latest save chose *)
NoLostChange == disk = last
(* what the person typed stays on screen until they save it *)
TypingKept == \A w \in Windows : \A k \in draft[w] : view[w][k] = typed[w][k]
(* a window with no notice pending and no typing shows exactly what is stored *)
CurrentShowsStored == \A w \in Windows : (~notice[w] /\ draft[w] = {}) => view[w] = disk
=========================================================================
