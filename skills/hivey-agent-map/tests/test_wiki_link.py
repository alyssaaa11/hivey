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

    def test_primary_desk_via_hub_and_alias(self):
        link = agent_map.wiki_link(self.page)
        self.assertEqual(link, agent_map.wiki_link(self.hub.parent / "alias-wiki" / self.page.name))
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

    def test_offline_or_unreadable(self):
        with patch.object(serve, "running", return_value=None), self.assertRaises(ValueError):
            agent_map.wiki_link(self.page)
        with patch.object(serve, "read_wiki_page", return_value=(False, "missing")), self.assertRaises(ValueError):
            agent_map.wiki_link(self.page)


if __name__ == "__main__":
    unittest.main()
