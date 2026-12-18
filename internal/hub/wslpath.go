package hub

import (
	"fmt"
	"strings"
)

const LocalEnvID = "local"

// MakeWSLEnvID returns the canonical environment ID for a WSL distro.
func MakeWSLEnvID(distro string) string {
	return "wsl:" + strings.TrimSpace(distro)
}

// ParseWSLEnvID extracts the distro name from an envID like "wsl:Ubuntu-24.04".
func ParseWSLEnvID(envID string) (string, bool) {
	if strings.HasPrefix(envID, "wsl:") {
		d := strings.TrimSpace(strings.TrimPrefix(envID, "wsl:"))
		if d != "" {
			return d, true
		}
	}
	return "", false
}

// ParseWSLUNCPath parses Windows WSL UNC paths such as:
//   - \\wsl.localhost\Ubuntu-24.04\home\projects\pier
//   - \\wsl$\Ubuntu-24.04\home\projects\pier
//   - //wsl.localhost/Ubuntu-24.04/home/projects/pier
// Returns (distro, linuxPath, ok).
func ParseWSLUNCPath(raw string) (string, string, bool) {
	p := strings.TrimSpace(raw)
	if p == "" {
		return "", "", false
	}
	norm := strings.ReplaceAll(p, "\\", "/")
	var rest string
	switch {
	case strings.HasPrefix(strings.ToLower(norm), "//wsl.localhost/"):
		rest = norm[len("//wsl.localhost/"):]
	case strings.HasPrefix(strings.ToLower(norm), "//wsl$/"):
		rest = norm[len("//wsl$/"):]
	default:
		return "", "", false
	}
	parts := strings.SplitN(rest, "/", 2)
	distro := strings.TrimSpace(parts[0])
	if distro == "" {
		return "", "", false
	}
	linuxPath := "/"
	if len(parts) == 2 && strings.TrimSpace(parts[1]) != "" {
		linuxPath = "/" + strings.TrimLeft(parts[1], "/")
	}
	return distro, linuxPath, true
}

// WindowsDriveToWSLPath converts a Windows path like "D:\CodeSpace\app" to "/mnt/d/CodeSpace/app".
func WindowsDriveToWSLPath(raw string) (string, bool) {
	p := strings.TrimSpace(raw)
	if len(p) < 2 || p[1] != ':' {
		return "", false
	}
	drive := p[0]
	if !((drive >= 'a' && drive <= 'z') || (drive >= 'A' && drive <= 'Z')) {
		return "", false
	}
	rest := strings.ReplaceAll(p[2:], "\\", "/")
	rest = strings.TrimLeft(rest, "/")
	if rest == "" {
		return fmt.Sprintf("/mnt/%c", toLowerASCII(drive)), true
	}
	return fmt.Sprintf("/mnt/%c/%s", toLowerASCII(drive), rest), true
}

func toLowerASCII(b byte) byte {
	if b >= 'A' && b <= 'Z' {
		return b + ('a' - 'A')
	}
	return b
}

// ResolveTarget normalizes (envID, path):
//   - A \\wsl.localhost\<distro>\... or \\wsl$\<distro>\... path automatically switches envID to wsl:<distro> and converts to a Linux path.
//   - A Windows drive path targeted at a WSL env automatically converts to /mnt/<drive>/...
//   - Empty envID defaults to LocalEnvID.
func ResolveTarget(envID, rawPath string) (resolvedEnvID string, resolvedPath string) {
	if distro, linuxPath, ok := ParseWSLUNCPath(rawPath); ok {
		return MakeWSLEnvID(distro), linuxPath
	}
	env := strings.TrimSpace(envID)
	if env == "" {
		env = LocalEnvID
	}
	if _, isWSL := ParseWSLEnvID(env); isWSL {
		if mntPath, ok := WindowsDriveToWSLPath(rawPath); ok {
			return env, mntPath
		}
	}
	return env, strings.TrimSpace(rawPath)
}

// EncodeScopedSessionID namespaces a remote session ID under its envID so hub routing is unambiguous.
func EncodeScopedSessionID(envID, remoteSessionID string) string {
	if envID == "" || envID == LocalEnvID {
		return remoteSessionID
	}
	return envID + "::" + remoteSessionID
}

// DecodeScopedSessionID splits a hub session ID into (envID, innerSessionID).
func DecodeScopedSessionID(scopedID string) (envID string, innerID string) {
	if idx := strings.Index(scopedID, "::"); idx > 0 {
		return scopedID[:idx], scopedID[idx+2:]
	}
	return LocalEnvID, scopedID
}
