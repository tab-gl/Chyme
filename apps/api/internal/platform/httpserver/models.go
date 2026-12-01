package httpserver

import (
	"net/http"
	"time"

	"github.com/tab-gl/chyme/apps/api/internal/platform/httpx"
	"github.com/tab-gl/chyme/apps/api/internal/pricing"
)

// ProviderInfo describes a provider Chyme can talk to.
type ProviderInfo struct {
	// ID is the stable identifier of the provider.
	ID string `json:"id"`
	// DisplayName is the human name.
	DisplayName string `json:"display_name"`
	// AuthScheme is how a credential is presented to the provider.
	AuthScheme string `json:"auth_scheme"`
}

// ModelsResponse is the payload of GET /v1/models.
//
// It carries the providers Chyme supports, the models Chyme knows about and
// the prices behind them. The prices are published rates, and every figure
// Chyme derives from them is an estimate — never an actual bill.
type ModelsResponse struct {
	// Providers are the supported providers.
	Providers []ProviderInfo `json:"providers"`
	// Models are the known models and their published prices.
	Models []pricing.Entry `json:"models"`
	// PricingCatalogVersion identifies the price list revision.
	PricingCatalogVersion string `json:"pricing_catalog_version"`
	// PricingVerifiedAt is when the price list was read from the providers.
	PricingVerifiedAt time.Time `json:"pricing_verified_at"`
	// Notice states what the prices are, so a reader never mistakes them
	// for a bill.
	Notice string `json:"notice"`
}

// modelsNotice explains the price list to the reader.
const modelsNotice = "Prices are the providers' published rates, read from their pricing pages " +
	"on the verification date. Any cost Chyme computes from them is an estimate, not a bill."

// handleModels serves the model registry.
//
// The route is public: it describes Chyme's own catalogue and holds nothing
// about the caller.
func (s *Server) handleModels(w http.ResponseWriter, r *http.Request) {
	response := ModelsResponse{
		Providers:             []ProviderInfo{},
		Models:                []pricing.Entry{},
		PricingCatalogVersion: s.deps.Pricing.Version,
		PricingVerifiedAt:     s.deps.Pricing.VerifiedAt,
		Notice:                modelsNotice,
	}

	if s.deps.Registry != nil {
		for _, provider := range s.deps.Registry.All() {
			response.Providers = append(response.Providers, ProviderInfo{
				ID:          provider.ID(),
				DisplayName: provider.DisplayName(),
				AuthScheme:  string(provider.AuthScheme()),
			})
		}
	}
	if len(s.deps.Pricing.Entries) > 0 {
		// Only the prices that are in force today are listed. A provider
		// that has announced a new price keeps it in the catalog, but the
		// registry shows what a request is charged now.
		response.Models = append(response.Models, s.deps.Pricing.Current(time.Now())...)
	}

	httpx.WriteJSON(w, http.StatusOK, response)
}

// providerIDs lists the supported provider identifiers.
func (s *Server) providerIDs() []string {
	if s.deps.Registry == nil {
		return nil
	}
	return s.deps.Registry.IDs()
}
