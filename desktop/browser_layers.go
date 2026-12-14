package main

import "math"

// Only geometry crosses into the native utility browser; app content stays in
// the main WebView. Limit the mask work independently of frontend input.
type browserShadow struct{ X, Y, Blur, Spread, R, G, B, A float64 }
type browserExclusion struct {
	X, Y, Width, Height, Radius float64
	Shadows                     []browserShadow
	PaintOutset                 float64
	PaintOnly                   bool
	PaintDiamond                bool
}

func validBrowserExclusions(input []browserExclusion) []browserExclusion {
	result := make([]browserExclusion, 0, min(len(input), 64))
	valid := func(values ...float64) bool {
		for _, value := range values {
			if math.IsNaN(value) || math.IsInf(value, 0) || math.Abs(value) > 10000 {
				return false
			}
		}
		return true
	}
	for _, region := range input {
		if len(result) == 64 {
			break
		}
		if !valid(region.X, region.Y, region.Width, region.Height, region.Radius, region.PaintOutset) || region.Width <= 0 || region.Height <= 0 || region.Radius < 0 || region.PaintOutset < 0 {
			continue
		}
		region.Radius = min(region.Radius, region.Width/2, region.Height/2)
		region.PaintOutset = min(region.PaintOutset, 64)
		shadows := make([]browserShadow, 0, 4)
		for _, shadow := range region.Shadows {
			if len(shadows) == 4 {
				break
			}
			if !valid(shadow.X, shadow.Y, shadow.Blur, shadow.Spread, shadow.R, shadow.G, shadow.B, shadow.A) || shadow.Blur < 0 {
				continue
			}
			shadow.Blur = min(shadow.Blur, 256)
			shadow.R = max(0, min(1, shadow.R))
			shadow.G = max(0, min(1, shadow.G))
			shadow.B = max(0, min(1, shadow.B))
			shadow.A = max(0, min(1, shadow.A))
			shadows = append(shadows, shadow)
		}
		region.Shadows = shadows
		result = append(result, region)
	}
	return result
}
