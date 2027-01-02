/**
 * Copyright 2017 Google Inc. All rights reserved.
 * Modifications copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the 'License');
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an 'AS IS' BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package browserhost

import (
	"runtime"
	"strings"
)

// Binding names follow Playwright 1.64.1 macEditingCommands.ts.
var macCommands = map[string][]string{
	"Backspace":                   {"deleteBackward"},
	"Escape":                      {"cancelOperation"},
	"ArrowUp":                     {"moveUp"},
	"ArrowDown":                   {"moveDown"},
	"ArrowLeft":                   {"moveLeft"},
	"ArrowRight":                  {"moveRight"},
	"F5":                          {"complete"},
	"Delete":                      {"deleteForward"},
	"Home":                        {"scrollToBeginningOfDocument"},
	"End":                         {"scrollToEndOfDocument"},
	"PageUp":                      {"scrollPageUp"},
	"PageDown":                    {"scrollPageDown"},
	"Shift+Backspace":             {"deleteBackward"},
	"Shift+Escape":                {"cancelOperation"},
	"Shift+ArrowUp":               {"moveUpAndModifySelection"},
	"Shift+ArrowDown":             {"moveDownAndModifySelection"},
	"Shift+ArrowLeft":             {"moveLeftAndModifySelection"},
	"Shift+ArrowRight":            {"moveRightAndModifySelection"},
	"Shift+F5":                    {"complete"},
	"Shift+Delete":                {"deleteForward"},
	"Shift+Home":                  {"moveToBeginningOfDocumentAndModifySelection"},
	"Shift+End":                   {"moveToEndOfDocumentAndModifySelection"},
	"Shift+PageUp":                {"pageUpAndModifySelection"},
	"Shift+PageDown":              {"pageDownAndModifySelection"},
	"Shift+Numpad5":               {"delete"},
	"Control+Tab":                 {"selectNextKeyView"},
	"Control+KeyA":                {"moveToBeginningOfParagraph"},
	"Control+KeyB":                {"moveBackward"},
	"Control+KeyD":                {"deleteForward"},
	"Control+KeyE":                {"moveToEndOfParagraph"},
	"Control+KeyF":                {"moveForward"},
	"Control+KeyH":                {"deleteBackward"},
	"Control+KeyK":                {"deleteToEndOfParagraph"},
	"Control+KeyL":                {"centerSelectionInVisibleArea"},
	"Control+KeyN":                {"moveDown"},
	"Control+KeyO":                {"moveBackward"},
	"Control+KeyP":                {"moveUp"},
	"Control+KeyT":                {"transpose"},
	"Control+KeyV":                {"pageDown"},
	"Control+KeyY":                {"yank"},
	"Control+Backspace":           {"deleteBackwardByDecomposingPreviousCharacter"},
	"Control+ArrowUp":             {"scrollPageUp"},
	"Control+ArrowDown":           {"scrollPageDown"},
	"Control+ArrowLeft":           {"moveToLeftEndOfLine"},
	"Control+ArrowRight":          {"moveToRightEndOfLine"},
	"Shift+Control+Tab":           {"selectPreviousKeyView"},
	"Shift+Control+KeyA":          {"moveToBeginningOfParagraphAndModifySelection"},
	"Shift+Control+KeyB":          {"moveBackwardAndModifySelection"},
	"Shift+Control+KeyE":          {"moveToEndOfParagraphAndModifySelection"},
	"Shift+Control+KeyF":          {"moveForwardAndModifySelection"},
	"Shift+Control+KeyN":          {"moveDownAndModifySelection"},
	"Shift+Control+KeyP":          {"moveUpAndModifySelection"},
	"Shift+Control+KeyV":          {"pageDownAndModifySelection"},
	"Shift+Control+Backspace":     {"deleteBackwardByDecomposingPreviousCharacter"},
	"Shift+Control+ArrowUp":       {"scrollPageUp"},
	"Shift+Control+ArrowDown":     {"scrollPageDown"},
	"Shift+Control+ArrowLeft":     {"moveToLeftEndOfLineAndModifySelection"},
	"Shift+Control+ArrowRight":    {"moveToRightEndOfLineAndModifySelection"},
	"Alt+Backspace":               {"deleteWordBackward"},
	"Alt+Escape":                  {"complete"},
	"Alt+ArrowUp":                 {"moveBackward", "moveToBeginningOfParagraph"},
	"Alt+ArrowDown":               {"moveForward", "moveToEndOfParagraph"},
	"Alt+ArrowLeft":               {"moveWordLeft"},
	"Alt+ArrowRight":              {"moveWordRight"},
	"Alt+Delete":                  {"deleteWordForward"},
	"Alt+PageUp":                  {"pageUp"},
	"Alt+PageDown":                {"pageDown"},
	"Shift+Alt+Backspace":         {"deleteWordBackward"},
	"Shift+Alt+Escape":            {"complete"},
	"Shift+Alt+ArrowUp":           {"moveParagraphBackwardAndModifySelection"},
	"Shift+Alt+ArrowDown":         {"moveParagraphForwardAndModifySelection"},
	"Shift+Alt+ArrowLeft":         {"moveWordLeftAndModifySelection"},
	"Shift+Alt+ArrowRight":        {"moveWordRightAndModifySelection"},
	"Shift+Alt+Delete":            {"deleteWordForward"},
	"Shift+Alt+PageUp":            {"pageUp"},
	"Shift+Alt+PageDown":          {"pageDown"},
	"Control+Alt+KeyB":            {"moveWordBackward"},
	"Control+Alt+KeyF":            {"moveWordForward"},
	"Control+Alt+Backspace":       {"deleteWordBackward"},
	"Shift+Control+Alt+KeyB":      {"moveWordBackwardAndModifySelection"},
	"Shift+Control+Alt+KeyF":      {"moveWordForwardAndModifySelection"},
	"Shift+Control+Alt+Backspace": {"deleteWordBackward"},
	"Meta+NumpadSubtract":         {"cancel"},
	"Meta+Backspace":              {"deleteToBeginningOfLine"},
	"Meta+ArrowUp":                {"moveToBeginningOfDocument"},
	"Meta+ArrowDown":              {"moveToEndOfDocument"},
	"Meta+ArrowLeft":              {"moveToLeftEndOfLine"},
	"Meta+ArrowRight":             {"moveToRightEndOfLine"},
	"Shift+Meta+NumpadSubtract":   {"cancel"},
	"Shift+Meta+Backspace":        {"deleteToBeginningOfLine"},
	"Shift+Meta+ArrowUp":          {"moveToBeginningOfDocumentAndModifySelection"},
	"Shift+Meta+ArrowDown":        {"moveToEndOfDocumentAndModifySelection"},
	"Shift+Meta+ArrowLeft":        {"moveToLeftEndOfLineAndModifySelection"},
	"Shift+Meta+ArrowRight":       {"moveToRightEndOfLineAndModifySelection"},
	"Meta+KeyA":                   {"selectAll"},
	"Meta+KeyC":                   {"copy"},
	"Meta+KeyX":                   {"cut"},
	"Meta+KeyV":                   {"paste"},
	"Meta+KeyZ":                   {"undo"},
	"Shift+Meta+KeyZ":             {"redo"},
}

func nativeKeyCommands(method string, params any) {
	if runtime.GOOS != "darwin" || method != "Input.dispatchKeyEvent" {
		return
	}
	p, ok := params.(map[string]any)
	if !ok || p["type"] != "keyDown" {
		return
	}
	if _, ok = p["text"]; !ok {
		p["type"] = "rawKeyDown"
	}
	mask := 0
	switch n := p["modifiers"].(type) {
	case int:
		mask = n
	case float64:
		mask = int(n)
	}
	parts := []string{}
	for _, m := range []struct {
		bit  int
		name string
	}{{8, "Shift"}, {2, "Control"}, {1, "Alt"}, {4, "Meta"}} {
		if mask&m.bit != 0 {
			parts = append(parts, m.name)
		}
	}
	code, _ := p["code"].(string)
	parts = append(parts, code)
	if commands := macCommands[strings.Join(parts, "+")]; len(commands) > 0 {
		p["commands"] = commands
	}
}
