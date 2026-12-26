package crushchat

// Refused identifies a refusal before native message admission. The chat
// controller may preserve the draft without reconciling an uncertain send.
type Refused struct{ Reason string }

func (e *Refused) Error() string { return e.Reason }
