----------------------------- MODULE CliKeyring -----------------------------
(***************************************************************************)
(* The CLI's API key save (packages/cli/src/commands/login.ts              *)
(* saveCredentials, config.ts `config set`): readStored, then              *)
(* persistApiKey (settings.ts) over the Keyring service (keyring.ts        *)
(* storeInKeyring), then writeStored, for logins that may overlap against  *)
(* one server origin and one config file.                                  *)
(*                                                                         *)
(* Atomic steps per login p, one per call another login can observe:       *)
(*   Begin   readStored: remember the account the config points to.        *)
(*   Write   keyring.set: "ok" and "readfail" store p's key, "setfail"     *)
(*           stores nothing (set returned false or the guard refused).     *)
(*   Check   keyring.get readback. A match keeps the keychain; otherwise   *)
(*           the login falls back to the config file and removes its       *)
(*           account (storeInKeyring).                                     *)
(*   Save    writeStored: an atomic rename, so the last writer wins.       *)
(*   Drop    dropPreviousEntry removes the previous account unless the     *)
(*           new config names it (keyring.remove).                         *)
(*                                                                         *)
(* Accounts: 0 is the account of an earlier login; with Bug = "none" each  *)
(* login p writes account p (a fresh uuid per login, keyringAccountFor).   *)
(*                                                                         *)
(* Bug selects a mutant: "shared_account" (one account per origin and      *)
(* file, the pre-fix code), "keep_on_failure" (no removal on fallback),    *)
(* "drop_before_save" (Drop runs right after Begin, the pre-fix order).    *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS Logins, Bug

ASSUME Logins \subseteq (Nat \ {0}) /\ Logins # {}
ASSUME Bug \in {"none", "shared_account", "keep_on_failure", "drop_before_save"}

Accounts == {0} \cup Logins
NoAccount == -1
\* Ring values: Empty, Old (the earlier login's key), or a login's key.
Empty == -1
Old == -2
Values == {Empty, Old} \cup Logins

Acct(p) == IF Bug = "shared_account" THEN 0 ELSE p

VARIABLES pc, prev, outcome, result, ring, cfg, cfgOwner

vars == <<pc, prev, outcome, result, ring, cfg, cfgOwner>>

AllDone == \A p \in Logins : pc[p] = "done"

Init ==
  /\ pc = [p \in Logins |-> "idle"]
  /\ prev = [p \in Logins |-> NoAccount]
  /\ outcome = [p \in Logins |-> "none"]
  /\ result = [p \in Logins |-> "none"]
  \* Either no config, or a pointer to the earlier login's entry.
  /\ \/ /\ cfg = [kind |-> "none", acct |-> NoAccount]
        /\ ring = [a \in Accounts |-> Empty]
     \/ /\ cfg = [kind |-> "ptr", acct |-> 0]
        /\ ring = [a \in Accounts |-> IF a = 0 THEN Old ELSE Empty]
  /\ cfgOwner = Old

Begin(p) ==
  /\ pc[p] = "idle"
  /\ prev' = [prev EXCEPT ![p] = IF cfg.kind = "ptr" THEN cfg.acct ELSE NoAccount]
  /\ pc' = [pc EXCEPT ![p] = IF Bug = "drop_before_save" THEN "begun" ELSE "ready"]
  /\ UNCHANGED <<outcome, result, ring, cfg, cfgOwner>>

\* The account p's config names after Save, or NoAccount for a plain config.
SavedAcct(p) == IF result[p] = "keychain" THEN Acct(p) ELSE NoAccount

DropPrev(p, keep) ==
  ring' = IF prev[p] # NoAccount /\ prev[p] # keep
            THEN [ring EXCEPT ![prev[p]] = Empty]
            ELSE ring

\* Mutant only: the pre-fix persistApiKey removed the previous account before writing.
DropEarly(p) ==
  /\ pc[p] = "begun"
  /\ DropPrev(p, Acct(p))
  /\ pc' = [pc EXCEPT ![p] = "ready"]
  /\ UNCHANGED <<prev, outcome, result, cfg, cfgOwner>>

Write(p) ==
  /\ pc[p] = "ready"
  /\ \E o \in {"ok", "readfail", "setfail"} :
       /\ outcome' = [outcome EXCEPT ![p] = o]
       /\ ring' = IF o = "setfail" THEN ring ELSE [ring EXCEPT ![Acct(p)] = p]
  /\ pc' = [pc EXCEPT ![p] = "wrote"]
  /\ UNCHANGED <<prev, result, cfg, cfgOwner>>

Check(p) ==
  /\ pc[p] = "wrote"
  /\ IF outcome[p] = "ok" /\ ring[Acct(p)] = p
       THEN /\ result' = [result EXCEPT ![p] = "keychain"]
            /\ ring' = ring
       ELSE /\ result' = [result EXCEPT ![p] = "config"]
            /\ ring' = IF Bug = "keep_on_failure" THEN ring
                       ELSE [ring EXCEPT ![Acct(p)] = Empty]
  /\ pc' = [pc EXCEPT ![p] = "checked"]
  /\ UNCHANGED <<prev, outcome, cfg, cfgOwner>>

Save(p) ==
  /\ pc[p] = "checked"
  /\ cfg' = IF result[p] = "keychain"
              THEN [kind |-> "ptr", acct |-> Acct(p)]
              ELSE [kind |-> "plain", acct |-> NoAccount]
  /\ cfgOwner' = p
  /\ pc' = [pc EXCEPT ![p] = IF Bug = "drop_before_save" THEN "done" ELSE "saved"]
  /\ UNCHANGED <<prev, outcome, result, ring>>

\* dropPreviousEntry, after writeStored.
Drop(p) ==
  /\ pc[p] = "saved"
  /\ DropPrev(p, SavedAcct(p))
  /\ pc' = [pc EXCEPT ![p] = "done"]
  /\ UNCHANGED <<prev, outcome, result, cfg, cfgOwner>>

Done == AllDone /\ UNCHANGED vars

Next ==
  \/ \E p \in Logins : Begin(p) \/ DropEarly(p) \/ Write(p) \/ Check(p) \/ Save(p) \/ Drop(p)
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ pc \in [Logins -> {"idle", "begun", "ready", "wrote", "checked", "saved", "done"}]
  /\ prev \in [Logins -> Accounts \cup {NoAccount}]
  /\ outcome \in [Logins -> {"none", "ok", "readfail", "setfail"}]
  /\ result \in [Logins -> {"none", "keychain", "config"}]
  /\ ring \in [Accounts -> Values]
  /\ cfg \in [kind : {"none", "ptr", "plain"}, acct : Accounts \cup {NoAccount}]
  /\ cfgOwner \in Logins \cup {Old}

(* In every state, a config pointer names an entry that holds the key of   *)
(* the login that wrote that config, never an empty entry or another       *)
(* login's key (which may belong to another Workspace).                    *)
PointerResolves ==
  cfg.kind = "ptr" => ring[cfg.acct] = cfgOwner

(* A login that fell back to the config file leaves no copy of its key in  *)
(* the keychain under its own account.                                     *)
FallbackLeavesNoEntry ==
  AllDone => \A p \in Logins : result[p] = "config" => ring[Acct(p)] # p

(* Reachability probes, not in the manifest: violated means reachable.     *)
NoPointerRun == ~(AllDone /\ cfg.kind = "ptr" /\ cfgOwner \in Logins)
NoFallbackRun == ~(AllDone /\ \E p \in Logins : result[p] = "config")
=============================================================================
