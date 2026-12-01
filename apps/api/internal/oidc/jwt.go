package oidc

import (
	"encoding/base64"
	"encoding/json"
	"strings"
)

// jwtHeader is the protected header of a JSON Web Token.
type jwtHeader struct {
	Algorithm string `json:"alg"`
	KeyID     string `json:"kid"`
	Type      string `json:"typ"`
}

// parsedToken is a decoded — but not yet verified — JSON Web Token.
type parsedToken struct {
	header       jwtHeader
	claims       map[string]any
	signingInput []byte
	// signatureSegment is the raw signature. It is decoded only after the
	// signing algorithm has been accepted, so an unsupported algorithm is
	// reported as such instead of as a malformed token.
	signatureSegment string
}

// parseJWT decodes a compact JWS.
//
// Nothing is trusted at this stage: the signature is checked against the
// provider's published keys before a single claim is read.
func parseJWT(rawToken string) (*parsedToken, error) {
	parts := strings.Split(rawToken, ".")
	if len(parts) != 3 {
		return nil, ErrInvalidToken
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, ErrInvalidToken
	}
	var header jwtHeader
	if err := json.Unmarshal(headerBytes, &header); err != nil {
		return nil, ErrInvalidToken
	}
	if header.Algorithm == "" {
		return nil, ErrInvalidToken
	}

	claimBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrInvalidToken
	}
	claims := map[string]any{}
	if err := json.Unmarshal(claimBytes, &claims); err != nil {
		return nil, ErrInvalidToken
	}

	return &parsedToken{
		header:           header,
		claims:           claims,
		signingInput:     []byte(parts[0] + "." + parts[1]),
		signatureSegment: parts[2],
	}, nil
}

// looksLikeJWT reports whether a token has the shape of a compact JWS.
//
// The shape alone proves nothing; it only decides which verification path is
// used. A token that claims to be a JWT is verified as one and is never
// quietly downgraded to an opaque token.
func looksLikeJWT(rawToken string) bool {
	return len(strings.Split(rawToken, ".")) == 3
}
