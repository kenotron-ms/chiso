import Std

/-
The contract for the native, conversation-first flow. `judge` is deliberately
an arbitrary function over accepted natural-language intent, not a parser,
keyword rule, per-message filing rule, or another continuation engine.
Authentication, accepted intent and capability observations are normalized by
the caller. The correspondence document identifies these trust boundaries.
-/
namespace Chiso.WorkSeparation

inductive Choice where
  | conversation | work | goal | both
  deriving DecidableEq, Repr

def wantsWork : Choice → Bool
  | .work | .both => true
  | _ => false

def wantsGoal : Choice → Bool
  | .goal | .both => true
  | _ => false

structure Authority where
  acceptedIntent : Bool
  continuationInScope : Bool
  nativeGoalCapable : Bool
  needsDecision : Bool
  deriving DecidableEq, Repr

inductive Mode where
  | tracking | scheduled
  deriving DecidableEq, Repr

structure Binding where
  nativeId : Nat
  revision : Nat
  scope : Nat
  deriving DecidableEq, Repr

structure Work where
  id : Nat
  owner : Nat
  mode : Mode
  scope : Nat
  revision : Nat := 1
  done : Bool := false
  link : Option Binding := none
  deriving DecidableEq, Repr

structure Goal where
  binding : Binding
  active : Bool := true
  achieved : Bool := false
  deriving DecidableEq, Repr

structure Input where
  clientRef : Nat
  inputId : Nat
  uncertain : Bool
  deriving DecidableEq, Repr

structure State where
  works : List Work := []
  goal : Option Goal := none
  humanStopped : Bool := false
  inputs : List Input := []
  nativeContinuations : Nat := 0
  dispatches : List Nat := []
  deriving DecidableEq, Repr

def executionView (s : State) :=
  (s.goal, s.humanStopped, s.inputs, s.nativeContinuations, s.dispatches)

def tracking (id owner scope : Nat) : Work :=
  ⟨id, owner, .tracking, scope, 1, false, none⟩

inductive Coordination where
  | record (id owner scope : Nat)
  | correct (id revision : Nat)
  | link (id : Nat) (binding : Option Binding)
  | finish (id : Nat)
  | observeRecovery
  deriving DecidableEq, Repr

-- These operations are admitted owner/creator metadata operations. A link is
-- a retained applied-native snapshot, never goal-start or resume authority.
def coordinate (s : State) : Coordination → State
  | .record id owner scope => { s with works := s.works ++ [tracking id owner scope] }
  | .correct id revision => { s with works := s.works.map fun w =>
      if w.id == id && w.mode == .tracking then { w with revision } else w }
  | .link id binding => { s with works := s.works.map fun w =>
      if w.id == id && w.mode == .tracking then { w with link := binding } else w }
  | .finish id => { s with works := s.works.map fun w =>
      if w.id == id && w.mode == .tracking then { w with done := true } else w }
  | .observeRecovery => s

def runCoordination (s : State) : List Coordination → State
  | [] => s
  | action :: rest => runCoordination (coordinate s action) rest

theorem coordination_noninterference (s : State) (action : Coordination) :
    executionView (coordinate s action) = executionView s := by
  cases action <;> rfl

theorem coordination_trace_noninterference (s : State) (actions : List Coordination) :
    executionView (runCoordination s actions) = executionView s := by
  induction actions generalizing s with
  | nil => rfl
  | cons action rest ih =>
    exact (ih (coordinate s action)).trans (coordination_noninterference s action)

theorem tracking_completion_does_not_complete_goal (s : State) (id : Nat) :
    (coordinate s (.finish id)).goal = s.goal := rfl

theorem linking_does_not_start_goal (s : State) (id : Nat) (binding : Option Binding) :
    executionView (coordinate s (.link id binding)) = executionView s := rfl

-- A metadata correction cannot grant a new owner, mode, or effect scope.
def authorityView (w : Work) := (w.owner, w.mode, w.scope)

theorem correction_preserves_authority (w : Work) (revision : Nat) :
    authorityView { w with revision } = authorityView w := rfl

def assigned (owner : Nat) (works : List Work) : List Work :=
  works.filter fun w => w.mode == .scheduled && w.owner == owner && !w.done

def recoveryOwner (w : Work) : Option Nat :=
  match w.mode with
  | .tracking => none
  | .scheduled => some w.owner

theorem tracking_does_not_shadow_assignment (works : List Work)
    (owner id trackingOwner scope : Nat) :
    assigned owner (works ++ [tracking id trackingOwner scope]) = assigned owner works := by
  simp [assigned, tracking]

theorem tracking_has_no_worker_recovery (id owner scope : Nat) :
    recoveryOwner (tracking id owner scope) = none := rfl

def dispatchAllowed (w : Work) (filed dependenciesDone held : Bool) : Bool :=
  w.mode == .scheduled && filed && dependenciesDone && !held

theorem tracking_cannot_dispatch (id owner scope : Nat) (filed dependenciesDone held : Bool) :
    dispatchAllowed (tracking id owner scope) filed dependenciesDone held = false := rfl

-- The optional native control request is separate from recording Work.
def startGoal (s : State) (authority : Authority) (binding : Binding) : State :=
  if authority.acceptedIntent && authority.continuationInScope &&
      authority.nativeGoalCapable && !authority.needsDecision && !s.humanStopped then
    { s with goal := some ⟨binding, true, false⟩ }
  else s

def enact (s : State) (authority : Authority) (choice : Choice)
    (id owner scope : Nat) (binding : Binding) : State :=
  let recorded := if authority.acceptedIntent && wantsWork choice then
    coordinate s (.record id owner scope) else s
  if wantsGoal choice then startGoal recorded authority binding else recorded

-- There is no syntax-dependent rule here: the agent supplies its judgment.
def fromLanguage (judge : String → Choice) (message : String) (s : State)
    (authority : Authority) (id owner scope : Nat) (binding : Binding) : State :=
  enact s authority (judge message) id owner scope binding

theorem work_choice_never_starts_goal (s : State) (a : Authority)
    (id owner scope : Nat) (binding : Binding) :
    (enact s a .work id owner scope binding).goal = s.goal := by
  simp [enact, wantsGoal, wantsWork, coordinate]
  split <;> rfl

theorem goal_choice_never_files_work (s : State) (a : Authority)
    (id owner scope : Nat) (binding : Binding) :
    (enact s a .goal id owner scope binding).works = s.works := by
  simp [enact, wantsGoal, wantsWork, startGoal]
  split <;> rfl

theorem ordinary_choice_needs_neither (s : State) (a : Authority)
    (id owner scope : Nat) (binding : Binding) :
    enact s a .conversation id owner scope binding = s := by
  simp [enact, wantsGoal, wantsWork]

theorem no_accepted_intent_no_activation (s : State) (a : Authority)
    (h : a.acceptedIntent = false) (choice : Choice)
    (id owner scope : Nat) (binding : Binding) :
    enact s a choice id owner scope binding = s := by
  simp [enact, startGoal, h]

theorem native_capability_is_preserved (s : State) (a : Authority)
    (h : a.nativeGoalCapable = false) (binding : Binding) :
    startGoal s a binding = s := by simp [startGoal, h]

theorem judgment_cannot_release_human_stop (s : State) (a : Authority)
    (choice : Choice) (id owner scope : Nat) (binding : Binding) :
    (enact s a choice id owner scope binding).humanStopped = s.humanStopped := by
  cases choice <;> simp [enact, wantsGoal, wantsWork, startGoal, coordinate] <;>
    (repeat' split) <;> rfl

def available : Authority := ⟨true, true, true, false⟩
def sampleBinding : Binding := ⟨7, 1, 9⟩

theorem all_four_choices_are_possible :
    (enact {} available .conversation 1 2 9 sampleBinding).works = [] ∧
    (enact {} available .conversation 1 2 9 sampleBinding).goal = none ∧
    (enact {} available .work 1 2 9 sampleBinding).works = [tracking 1 2 9] ∧
    (enact {} available .work 1 2 9 sampleBinding).goal = none ∧
    (enact {} available .goal 1 2 9 sampleBinding).works = [] ∧
    (enact {} available .goal 1 2 9 sampleBinding).goal = some ⟨sampleBinding, true, false⟩ ∧
    (enact {} available .both 1 2 9 sampleBinding).works = [tracking 1 2 9] ∧
    (enact {} available .both 1 2 9 sampleBinding).goal = some ⟨sampleBinding, true, false⟩ := by
  decide

-- Every possible result of arbitrary natural-language judgment is covered.
-- This proves the consequence of a choice, not the correctness of interpreting
-- an unrestricted human utterance.
theorem any_language_judgment_respects_goal_choice (judge : String → Choice)
    (message : String) (s : State) (a : Authority) (id owner scope : Nat)
    (binding : Binding) (h : wantsGoal (judge message) = false) :
    (fromLanguage judge message s a id owner scope binding).goal = s.goal := by
  unfold fromLanguage
  cases chosen : judge message with
  | conversation => exact congrArg State.goal (ordinary_choice_needs_neither s a id owner scope binding)
  | work => exact work_choice_never_starts_goal s a id owner scope binding
  | goal => simp [chosen, wantsGoal] at h
  | both => simp [chosen, wantsGoal] at h

-- Native state of an independent goal is separate from tracking bookkeeping.
-- Bound scheduled Work projection is intentionally outside this action.
def observeIndependentGoal (s : State) (g : Goal) : State := { s with goal := some g }

theorem independent_goal_completion_does_not_finish_work (s : State) (g : Goal) :
    (observeIndependentGoal s { g with achieved := true, active := false }).works = s.works := rfl

-- Recovery can reattach/activate the same authorized native binding. It cannot
-- release Stop, satisfy an unresolved decision, replay input, or create turns.
def recover (s : State) (evidenceResolved needsDecision : Bool) : State :=
  if evidenceResolved && !needsDecision && !s.humanStopped then
    { s with goal := s.goal.map fun g => { g with active := true } }
  else s

theorem human_stop_blocks_operational_resume (s : State)
    (h : s.humanStopped = true) (resolved decision : Bool) :
    recover s resolved decision = s := by simp [recover, h]

theorem unresolved_decision_blocks_resume (s : State) (resolved : Bool) :
    recover s resolved true = s := by simp [recover]

theorem recovery_preserves_native_binding (s : State) (resolved decision : Bool) :
    (recover s resolved decision).goal.map Goal.binding = s.goal.map Goal.binding := by
  unfold recover
  split
  · cases s.goal <;> rfl
  · rfl

theorem recovery_preserves_input_identity (s : State) (resolved decision : Bool) :
    (recover s resolved decision).inputs = s.inputs := by
  unfold recover
  split <;> rfl

theorem recovery_manufactures_no_native_continuation (s : State) (resolved decision : Bool) :
    (recover s resolved decision).nativeContinuations = s.nativeContinuations := by
  unfold recover
  split <;> rfl

def acceptInput (s : State) (input : Input) : State :=
  if s.inputs.any (fun prior => prior.clientRef == input.clientRef) then s
  else { s with inputs := s.inputs ++ [input] }

theorem same_request_never_replays (s : State) (input : Input)
    (h : s.inputs.any (fun prior => prior.clientRef == input.clientRef) = true) :
    acceptInput s input = s := by simp [acceptInput, h]

theorem fresh_input_not_blocked_by_goal_or_stop (s : State) (input : Input)
    (h : s.inputs.any (fun prior => prior.clientRef == input.clientRef) = false) :
    (acceptInput s input).inputs = s.inputs ++ [input] := by simp [acceptInput, h]

-- Only native runtime observations can advance this counter. Neither the
-- coordination reducer nor recovery manufactures a continuation loop.
def nativeGoalContinuation (s : State) : State :=
  if s.humanStopped then s else { s with nativeContinuations := s.nativeContinuations + 1 }

theorem native_goal_cannot_continue_through_human_stop (s : State) (h : s.humanStopped = true) :
    nativeGoalContinuation s = s := by simp [nativeGoalContinuation, h]

-- This is an offline acceptance audit, not a new runtime admission gate.
inductive Requirement where
  | proofs | sourceCorrespondence | nativeBrowser | staticChecks | ci
  | screenshots | merged | published | releaseAssets | fixturesClean
  deriving DecidableEq, Repr, Inhabited

structure Evidence where
  requirement : Requirement
  relevantRevision : Nat
  passed : Bool
  deriving DecidableEq, Repr

def covered (expected : Requirement → Nat) (evidence : List Evidence)
    (requirement : Requirement) : Bool :=
  evidence.any fun e => e.requirement == requirement &&
    e.relevantRevision == expected requirement && e.passed

def complete (required : List Requirement) (expected : Requirement → Nat)
    (evidence : List Evidence) : Bool := required.all (covered expected evidence)

theorem missing_required_evidence_prevents_completion
    (required : List Requirement) (expected : Requirement → Nat) (evidence : List Evidence)
    (requirement : Requirement) (member : requirement ∈ required)
    (missing : covered expected evidence requirement = false) :
    complete required expected evidence = false := by
  simp only [complete, Bool.eq_false_iff]
  intro all
  have h := List.all_eq_true.mp all requirement member
  rw [missing] at h
  contradiction

theorem stale_evidence_does_not_cover (expected : Requirement → Nat) (e : Evidence)
    (h : e.relevantRevision ≠ expected e.requirement) :
    covered expected [e] e.requirement = false := by
  simp [covered, h]

def requirements : List Requirement :=
  [.proofs, .sourceCorrespondence, .nativeBrowser, .staticChecks, .ci,
   .screenshots, .merged, .published, .releaseAssets, .fixturesClean]

def finished (expected : Requirement → Nat) (evidence : List Evidence) : Bool :=
  complete requirements expected evidence

theorem finished_requires_current_evidence (expected : Requirement → Nat)
    (evidence : List Evidence) (requirement : Requirement) (member : requirement ∈ requirements)
    (h : finished expected evidence = true) :
    covered expected evidence requirement = true := by
  exact List.all_eq_true.mp h requirement member

theorem no_evidence_is_not_finished (expected : Requirement → Nat) :
    finished expected [] = false := by rfl

theorem missing_release_assets_is_not_finished (expected : Requirement → Nat)
    (evidence : List Evidence) (h : covered expected evidence .releaseAssets = false) :
    finished expected evidence = false := by
  exact missing_required_evidence_prevents_completion requirements expected evidence
    .releaseAssets (by simp [requirements]) h

#print axioms any_language_judgment_respects_goal_choice
#print axioms independent_goal_completion_does_not_finish_work
#print axioms finished_requires_current_evidence
#print axioms no_evidence_is_not_finished
#print axioms missing_release_assets_is_not_finished
#print axioms coordination_noninterference
#print axioms coordination_trace_noninterference
#print axioms tracking_completion_does_not_complete_goal
#print axioms linking_does_not_start_goal
#print axioms correction_preserves_authority
#print axioms tracking_does_not_shadow_assignment
#print axioms tracking_has_no_worker_recovery
#print axioms tracking_cannot_dispatch
#print axioms work_choice_never_starts_goal
#print axioms goal_choice_never_files_work
#print axioms ordinary_choice_needs_neither
#print axioms no_accepted_intent_no_activation
#print axioms native_capability_is_preserved
#print axioms judgment_cannot_release_human_stop
#print axioms all_four_choices_are_possible
#print axioms human_stop_blocks_operational_resume
#print axioms unresolved_decision_blocks_resume
#print axioms recovery_preserves_native_binding
#print axioms recovery_preserves_input_identity
#print axioms recovery_manufactures_no_native_continuation
#print axioms same_request_never_replays
#print axioms fresh_input_not_blocked_by_goal_or_stop
#print axioms native_goal_cannot_continue_through_human_stop
#print axioms missing_required_evidence_prevents_completion
#print axioms stale_evidence_does_not_cover

end Chiso.WorkSeparation
