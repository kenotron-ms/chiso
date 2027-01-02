package browserautomation

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	MaxScriptBytes               = 16384
	maxBrowserEvalResultBytes    = 65536
	maxBrowserEvalDepth          = 32
	maxBrowserEvalErrorBytes     = 2048
	maxBrowserEvalErrorNameBytes = 128
)

var ErrTimeout = errors.New("JavaScript evaluation timed out")

type browserEvalError struct {
	Code    string `json:"code"`
	Name    string `json:"name,omitempty"`
	Message string `json:"message"`
}

type Outcome struct {
	OK        bool              `json:"ok"`
	Value     json.RawMessage   `json:"value,omitempty"`
	Undefined bool              `json:"undefined,omitempty"`
	Error     *browserEvalError `json:"error,omitempty"`
}

func Evaluate(script string, run func(body string) (string, error)) Outcome {
	expr := strings.TrimSuffix(strings.TrimSpace(script), ";")
	raw, err := run(buildBrowserEvaluateBody(expr, true))
	if err != nil && isBrowserEvalSyntaxError(err) {
		raw, err = run(buildBrowserEvaluateBody(script, false))
	}
	if err != nil {
		return browserEvalFailure(err)
	}
	return parseBrowserEvalOutcome(raw)
}

func isBrowserEvalSyntaxError(err error) bool {
	return err != nil && strings.HasPrefix(err.Error(), "js_exception:")
}

func browserEvalFailure(err error) Outcome {
	if errors.Is(err, ErrTimeout) {
		return Outcome{
			OK:    false,
			Error: &browserEvalError{Code: "timeout", Message: "JavaScript evaluation timed out"},
		}
	}
	msg := err.Error()
	if detail, ok := strings.CutPrefix(msg, "js_exception:"); ok {
		detail = strings.TrimSpace(detail)
		detail = strings.TrimPrefix(detail, "SyntaxError:")
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "Invalid JavaScript syntax"
		}
		return Outcome{
			OK: false,
			Error: &browserEvalError{
				Code:    "syntax_error",
				Name:    "SyntaxError",
				Message: clampUTF8(detail, maxBrowserEvalErrorBytes),
			},
		}
	}
	if detail, ok := strings.CutPrefix(msg, "non_json_result:"); ok {
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "JavaScript result is not JSON-compatible"
		}
		return Outcome{
			OK:    false,
			Error: &browserEvalError{Code: "non_json_result", Message: clampUTF8(detail, maxBrowserEvalErrorBytes)},
		}
	}
	if detail, ok := strings.CutPrefix(msg, "webview_error:"); ok {
		detail = strings.TrimSpace(detail)
		if detail == "" {
			detail = "JavaScript evaluation failed"
		}
		return Outcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: clampUTF8(detail, maxBrowserEvalErrorBytes)},
		}
	}
	return Outcome{
		OK:    false,
		Error: &browserEvalError{Code: "webview_error", Message: clampUTF8(strings.TrimSpace(msg), maxBrowserEvalErrorBytes)},
	}
}

func parseBrowserEvalOutcome(raw string) Outcome {
	if len(raw) > maxBrowserEvalResultBytes+4096 {
		return Outcome{
			OK: false,
			Error: &browserEvalError{
				Code:    "result_too_large",
				Message: fmt.Sprintf("JavaScript result exceeded %d byte limit", maxBrowserEvalResultBytes),
			},
		}
	}
	var outcome Outcome
	if err := json.Unmarshal([]byte(raw), &outcome); err != nil {
		return Outcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: "browser returned an invalid evaluation result"},
		}
	}
	if outcome.OK {
		if len(outcome.Value) == 0 || !json.Valid(outcome.Value) {
			return Outcome{
				OK:    false,
				Error: &browserEvalError{Code: "webview_error", Message: "browser returned an invalid evaluation value"},
			}
		}
		if len(outcome.Value) > maxBrowserEvalResultBytes {
			return Outcome{
				OK: false,
				Error: &browserEvalError{
					Code:    "result_too_large",
					Message: fmt.Sprintf("JavaScript result exceeded %d byte limit", maxBrowserEvalResultBytes),
				},
			}
		}
		outcome.Error = nil
		return outcome
	}
	if outcome.Error == nil {
		return Outcome{
			OK:    false,
			Error: &browserEvalError{Code: "webview_error", Message: "JavaScript evaluation failed"},
		}
	}
	if outcome.Error.Code == "" {
		outcome.Error.Code = "js_exception"
	}
	outcome.Error.Name = clampUTF8(outcome.Error.Name, maxBrowserEvalErrorNameBytes)
	outcome.Error.Message = clampUTF8(outcome.Error.Message, maxBrowserEvalErrorBytes)
	outcome.Value = nil
	outcome.Undefined = false
	return outcome
}

func clampUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func buildBrowserEvaluateBody(script string, asExpression bool) string {
	var runner string
	if asExpression {
		runner = "await (async () => (\n" + script + "\n))()"
	} else {
		runner = "await (async () => {\n" + script + "\n})()"
	}
	return `const __chisoLimit = ` + strconv.Itoa(maxBrowserEvalResultBytes) + `;
const __chisoMaxDepth = ` + strconv.Itoa(maxBrowserEvalDepth) + `;
const __chisoCode = Symbol();
const __chisoTrim = (text, max) => {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) : s;
};
const __chisoFail = (code, message, name) => {
  const err = { code, message: __chisoTrim(message, ` + strconv.Itoa(maxBrowserEvalErrorBytes) + `) };
  if (name) err.name = __chisoTrim(name, ` + strconv.Itoa(maxBrowserEvalErrorNameBytes) + `);
  return JSON.stringify({ ok: false, error: err });
};
const __chisoUTF8Len = typeof TextEncoder === 'function'
  ? (enc => s => enc.encode(s).length)(new TextEncoder())
  : s => s.length * 3;
const __chisoEncode = root => {
  let bytes = 0;
  const seen = new Set();
  const addBytes = n => {
    bytes += n;
    if (bytes > __chisoLimit) {
      const e = new Error('JavaScript result exceeded ' + __chisoLimit + ' byte limit');
      e[__chisoCode] = 'result_too_large';
      throw e;
    }
  };
  const nonJSON = message => {
    const e = new Error(message);
    e[__chisoCode] = 'non_json_result';
    throw e;
  };
  const encode = (value, depth) => {
    if (depth > __chisoMaxDepth) {
      nonJSON('JavaScript result exceeded maximum nesting depth of ' + __chisoMaxDepth);
    }
    if (value === null) {
      addBytes(4);
      return 'null';
    }
    const kind = typeof value;
    if (kind === 'boolean') {
      addBytes(value ? 4 : 5);
      return value ? 'true' : 'false';
    }
    if (kind === 'number') {
      if (!Number.isFinite(value)) {
        nonJSON('JavaScript result contains a non-finite number');
      }
      const s = String(value);
      addBytes(s.length);
      return s;
    }
    if (kind === 'string') {
      if (value.length > __chisoLimit) {
        addBytes(__chisoLimit + 1);
      }
      const s = JSON.stringify(value);
      addBytes(__chisoUTF8Len(s));
      return s;
    }
    if (kind === 'bigint' || kind === 'function' || kind === 'symbol' || kind === 'undefined') {
      nonJSON('JavaScript result contains non-JSON type: ' + kind);
    }
    if (typeof Window !== 'undefined' && value instanceof Window) {
      nonJSON('DOM Window is not JSON-compatible');
    }
    if (typeof Node !== 'undefined' && value instanceof Node) {
      nonJSON('DOM Node is not JSON-compatible');
    }
    if (seen.has(value)) {
      nonJSON('JavaScript result contains a circular reference');
    }
    if (typeof value.toJSON === 'function') {
      seen.add(value);
      try {
        return encode(value.toJSON(), depth + 1);
      } finally {
        seen.delete(value);
      }
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        addBytes(2);
        const parts = [];
        for (let i = 0; i < value.length; i++) {
          if (i > 0) addBytes(1);
          const item = value[i];
          if (item === undefined) {
            addBytes(4);
            parts.push('null');
          } else {
            parts.push(encode(item, depth + 1));
          }
        }
        return '[' + parts.join(',') + ']';
      }
      if (value instanceof Map || value instanceof Set || value instanceof RegExp || value instanceof Error || value instanceof Promise || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        nonJSON('JavaScript result contains non-JSON object: ' + Object.prototype.toString.call(value));
      }
      addBytes(2);
      const keys = Object.keys(value);
      if (keys.length > __chisoLimit) {
        addBytes(__chisoLimit + 1);
      }
      const parts = [];
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const prop = value[key];
        if (prop === undefined) continue;
        if (parts.length > 0) addBytes(1);
        const encodedKey = JSON.stringify(key);
        addBytes(__chisoUTF8Len(encodedKey) + 1);
        parts.push(encodedKey + ':' + encode(prop, depth + 1));
      }
      return '{' + parts.join(',') + '}';
    } finally {
      seen.delete(value);
    }
  };
  return encode(root, 0);
};
try {
  const __chisoValue = ` + runner + `;
  if (__chisoValue === undefined) {
    return '{"ok":true,"value":null,"undefined":true}';
  }
  return '{"ok":true,"value":' + __chisoEncode(__chisoValue) + '}';
} catch (__chisoErr) {
  try {
    if (__chisoErr && typeof __chisoErr === 'object' && typeof __chisoErr[__chisoCode] === 'string') {
      return __chisoFail(__chisoErr[__chisoCode], __chisoErr.message);
    }
    const name = __chisoErr && typeof __chisoErr === 'object' && typeof __chisoErr.name === 'string' && __chisoErr.name ? __chisoErr.name : 'Error';
    const message = __chisoErr && typeof __chisoErr === 'object' && 'message' in __chisoErr ? __chisoErr.message : __chisoErr;
    return __chisoFail('js_exception', message, name);
  } catch {
    return '{"ok":false,"error":{"code":"js_exception","name":"Error","message":"JavaScript exception occurred"}}';
  }
}`
}
