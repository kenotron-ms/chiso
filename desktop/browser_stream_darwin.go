//go:build darwin

package main

/*
#include <stdint.h>
#include <stdlib.h>
void browserStreamSetViewed(void*,int);
void browserStreamSetAgent(void*,int);
void browserStreamSetControl(void*,int);
void browserStreamResize(void*,double,double,double);
void browserStreamSnapshot(void*,uint64_t);
int browserStreamInput(void*,const char*,const char*);
*/
import "C"

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/kenotron-ms/chiso/internal/browserhost"
	"github.com/wailsapp/wails/v3/pkg/application"
)

var browserStreamOwners sync.Map
var streamRequests = struct {
	sync.Mutex
	entries map[uint64]chan streamResult
}{entries: map[uint64]chan streamResult{}}
var streamSequence atomic.Uint64

type streamResult struct {
	data []byte
	err  error
}

//export chisoBrowserStreamResult
func chisoBrowserStreamResult(id C.uint64_t, data unsafe.Pointer, size C.int, message *C.char) {
	streamRequests.Lock()
	ch := streamRequests.entries[uint64(id)]
	delete(streamRequests.entries, uint64(id))
	streamRequests.Unlock()
	if ch == nil {
		return
	}
	r := streamResult{}
	if message != nil {
		r.err = errors.New(C.GoString(message))
	} else if size < 1 || size > 16<<20 {
		r.err = errors.New("Browser frame unavailable")
	} else {
		r.data = C.GoBytes(data, size)
	}
	ch <- r
}

//export chisoBrowserNativeInput
func chisoBrowserNativeInput(id *C.char) C.int {
	value, ok := browserStreamOwners.Load(C.GoString(id))
	if !ok {
		return 0
	}
	if value.(*Companion).browserNativeMayInput(C.GoString(id)) {
		return 1
	}
	return 0
}
func (c *Companion) streamPointer(id string) (unsafe.Pointer, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if t := c.browserTabs[id]; t != nil {
		return t.view, nil
	}
	return nil, errors.New("Browser tab closed")
}
func (c *Companion) browserStreamSnapshot(ctx context.Context, id string) ([]byte, error) {
	p, e := c.streamPointer(id)
	if e != nil {
		return nil, e
	}
	seq := streamSequence.Add(1)
	ch := make(chan streamResult, 1)
	streamRequests.Lock()
	streamRequests.entries[seq] = ch
	streamRequests.Unlock()
	defer func() { streamRequests.Lock(); delete(streamRequests.entries, seq); streamRequests.Unlock() }()
	application.InvokeSync(func() { C.browserStreamSnapshot(p, C.uint64_t(seq)) })
	select {
	case r := <-ch:
		return r.data, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
func (c *Companion) browserStreamInput(id, kind string, params map[string]any) error {
	p, e := c.streamPointer(id)
	if e != nil {
		return e
	}
	data, e := json.Marshal(params)
	if e != nil {
		return e
	}
	k, v := C.CString(kind), C.CString(string(data))
	defer C.free(unsafe.Pointer(k))
	defer C.free(unsafe.Pointer(v))
	var ok C.int
	application.InvokeSync(func() { ok = C.browserStreamInput(p, k, v) })
	if ok != 1 {
		return errors.New("Input unconfirmed")
	}
	return nil
}
func (c *Companion) browserStreamResize(id string, v browserhost.Viewport) error {
	p, e := c.streamPointer(id)
	if e != nil {
		return e
	}
	application.InvokeSync(func() { C.browserStreamResize(p, C.double(v.Width), C.double(v.Height), C.double(v.Scale)) })
	return nil
}
func (c *Companion) browserStreamViewed(id string, value bool) error {
	p, e := c.streamPointer(id)
	if e != nil {
		return e
	}
	flag := C.int(0)
	if value {
		flag = 1
	}
	application.InvokeSync(func() { C.browserStreamSetViewed(p, flag) })
	return nil
}
func (c *Companion) browserStreamAgent(id string, value bool) error {
	p, e := c.streamPointer(id)
	if e != nil {
		return e
	}
	flag := C.int(0)
	if value {
		flag = 1
	}
	application.InvokeSync(func() { C.browserStreamSetAgent(p, flag) })
	return nil
}
func (c *Companion) browserStreamControl(id string, kind int) error {
	p, e := c.streamPointer(id)
	if e != nil {
		return e
	}
	application.InvokeSync(func() { C.browserStreamSetControl(p, C.int(kind)) })
	return nil
}
