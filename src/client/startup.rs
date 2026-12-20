use super::*;

// hivey: Apple Terminal skips kitty image previews.
/// Apple Terminal prints Kitty image payloads as text. Check the outer terminal
/// per client so other clients on the same server can still display images.
pub(super) fn kitty_graphics_enabled(config: &crate::config::Config, term_program: &str) -> bool {
    config.kitty_graphics_enabled() && !term_program.eq_ignore_ascii_case("Apple_Terminal")
}

/// Runs the thin client and enters the main event loop.
pub fn run_client() -> io::Result<()> {
    run_client_with_mode(None, None, "connecting to server")
}

#[cfg(unix)]
pub fn run_terminal_attach(terminal_id: String, takeover: bool) -> io::Result<()> {
    run_client_with_mode(
        Some((terminal_id, takeover)),
        Some(AttachEscapeState::default()),
        "attaching to terminal",
    )
}

#[cfg(windows)]
pub fn run_terminal_attach(_terminal_id: String, _takeover: bool) -> io::Result<()> {
    debug_assert!(!crate::platform::capabilities().direct_terminal_attach);
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "direct terminal attach is not supported on Windows yet",
    ))
}

// hivey: tests for the Apple Terminal preview skip.
#[cfg(test)]
mod tests {
    use super::kitty_graphics_enabled;
    use crate::config::Config;

    #[test]
    fn apple_terminal_skips_kitty_graphics_even_when_enabled() {
        let mut config = Config::default();
        assert!(!kitty_graphics_enabled(&config, "Apple_Terminal"));
        config.terminal.kitty_graphics = Some(true);
        assert!(!kitty_graphics_enabled(&config, "apple_terminal"));
        assert!(config.kitty_graphics_enabled());
    }

    #[test]
    fn other_terminals_keep_the_configured_graphics_policy() {
        let mut config = Config::default();
        for program in ["ghostty", "WezTerm", "kitty", ""] {
            assert!(kitty_graphics_enabled(&config, program));
        }
        config.terminal.kitty_graphics = Some(false);
        assert!(!kitty_graphics_enabled(&config, "ghostty"));
    }
}
