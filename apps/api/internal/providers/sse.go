package providers

import (
	"bufio"
	"errors"
	"io"
	"net/http"
	"strings"
)

// maxSSELineBytes bounds a single line of a server-sent events stream.
const maxSSELineBytes = 1 << 20

// sseEvent is one raw server-sent event.
type sseEvent struct {
	// Name is the event name, when the provider sets one.
	Name string
	// Data is the concatenated data payload.
	Data string
}

// sseReader reads a server-sent events stream.
//
// It is the standard-library implementation of the event stream format: lines
// are read until a blank line ends an event, `data:` lines are concatenated
// with a newline, and a comment line is ignored. The reader is bounded, so a
// provider cannot make Chyme allocate without limit.
type sseReader struct {
	scanner *bufio.Scanner
	body    io.ReadCloser
}

// newSSEReader reads an event stream from a response.
func newSSEReader(resp *http.Response) *sseReader {
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64<<10), maxSSELineBytes)
	return &sseReader{scanner: scanner, body: resp.Body}
}

// next returns the next event, or io.EOF at the end of the stream.
func (r *sseReader) next() (sseEvent, error) {
	var (
		name strings.Builder
		data strings.Builder
		seen bool
	)

	for r.scanner.Scan() {
		line := strings.TrimRight(r.scanner.Text(), "\r")

		if line == "" {
			if seen {
				return sseEvent{Name: name.String(), Data: data.String()}, nil
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			// A comment, usually a keep-alive.
			continue
		}

		field, value, found := strings.Cut(line, ":")
		if !found {
			field, value = line, ""
		}
		value = strings.TrimPrefix(value, " ")

		switch field {
		case "event":
			name.WriteString(value)
		case "data":
			if seen {
				data.WriteString("\n")
			}
			data.WriteString(value)
		}
		seen = true
	}

	if err := r.scanner.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return sseEvent{}, io.ErrUnexpectedEOF
		}
		return sseEvent{}, err
	}
	if seen {
		return sseEvent{Name: name.String(), Data: data.String()}, nil
	}
	return sseEvent{}, io.EOF
}

// close releases the underlying body.
func (r *sseReader) close() error {
	return r.body.Close()
}
