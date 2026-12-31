"""Run with python3 -I skills/hivey-agent-map/tests/test_wiki_link.py."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import agent_map
import serve


class WikiLinkTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.hub = base / "hub"
        self.hub.mkdir()
        alias = base / "alias-wiki"
        alias.symlink_to(self.hub, target_is_directory=True)
        self.page = self.hub / "weekly #1 & café?.md"
        self.page.write_text("# Test page")
        self.outside = base / "private.md"
        self.outside.write_text("outside")
        desks = [
            {"id": "other", "wiki": {"dir": str(base / "other"), "short": "~/other"}},
            {"id": "secondary", "role": "session", "wiki": {"dir": str(alias), "short": "~/alias-wiki"}},
            {"id": "team/w1:p3", "role": "agent", "wiki": {"dir": str(alias), "short": "~/alias-wiki"}},
        ]
        fleet = base / "fleet.json"
        fleet.write_text(json.dumps({"agents": desks}))
        for mock in (patch.object(serve, "FLEET_JSON", fleet), patch.object(serve, "running", return_value=45678)):
            mock.start()
            self.addCleanup(mock.stop)
        startup = patch.object(serve, "ensure", return_value=49123)
        self.ensure = startup.start()
        self.addCleanup(startup.stop)

    def test_primary_desk_via_hub_and_alias(self):
        link = agent_map.wiki_link(self.page)
        self.assertEqual(link, agent_map.wiki_link(self.hub.parent / "alias-wiki" / self.page.name))
        self.ensure.assert_not_called()
        url = urlsplit(link)
        self.assertEqual((url.scheme, url.netloc, url.path), ("http", "127.0.0.1:45678", "/fleet/"))
        self.assertEqual(parse_qs(url.query), {"details": ["team/w1:p3"], "wiki": [self.page.name],
                                               "wikiRoot": ["~/alias-wiki"]})

    def test_missing_nonwiki_and_escaping_symlink(self):
        escape = self.hub / "escape.md"
        escape.symlink_to(self.outside)
        for path in (self.outside, escape, self.hub / "missing.md", self.hub):
            with self.subTest(path=path), self.assertRaises((ValueError, FileNotFoundError)):
                agent_map.wiki_link(path)

    def test_offline_starts_reader_and_uses_actual_port(self):
        with patch.object(serve, "running", return_value=None):
            link = agent_map.wiki_link(self.page)
        self.ensure.assert_called_once_with()
        self.assertEqual(urlsplit(link).netloc, "127.0.0.1:49123")

    def test_failed_start_reports_error(self):
        self.ensure.return_value = None
        with patch.object(serve, "running", return_value=None), self.assertRaisesRegex(ValueError, "could not start"):
            agent_map.wiki_link(self.page)

    def test_unreadable_page_does_not_start_reader(self):
        with patch.object(serve, "running", return_value=None), patch.object(serve, "read_wiki_page", return_value=(False, "missing")):
            with self.assertRaisesRegex(ValueError, "could not resolve"):
                agent_map.wiki_link(self.page)
        self.ensure.assert_not_called()


if __name__ == "__main__":
    unittest.main()
