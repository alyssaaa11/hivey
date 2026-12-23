"""A wiki's reports are listed on their own (wiki.reports), so a report stays on a favorite's 📊 after later
pages change and push it off the 8 newest pages (ceo, 2026-12-20).
Run: python3 -I skills/hivey-agent-map/tests/test_wiki_reports.py [path/to/fleet.py]"""
import importlib.util, os, sys, tempfile, time
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "scripts", "fleet.py")
sys.path.insert(0, os.path.dirname(os.path.abspath(src)))
spec = importlib.util.spec_from_file_location("fleet", src); f = importlib.util.module_from_spec(spec); spec.loader.exec_module(f)
res = []
def check(name, got, want):
    res.append(got == want); print(("PASS " if got == want else "FAIL ") + f"{name}: got {got!r}, want {want!r}")

with tempfile.TemporaryDirectory() as home:
    wiki = os.path.join(home, "agent", "agent-wiki")
    os.makedirs(os.path.join(wiki, "wiki", "reports")); os.makedirs(os.path.join(wiki, "wiki", "ideas"))
    open(os.path.join(wiki, "index.md"), "w").write("# index\n")
    now = time.time()
    def page(rel, title, age):
        p = os.path.join(wiki, rel); open(p, "w").write(f"# {title}\n"); os.utime(p, (now - age, now - age))
    page("wiki/reports/2026-12-19.md", "Daily 19", 3000)
    page("wiki/reports/2026-12-20-newsletters.md", "Newsletters", 2000)
    for i in range(10):  # later pages that are not reports
        page(f"wiki/ideas/idea-{i}.md", f"Idea {i}", 100 + i)
    w = f.wiki_info(os.path.join(home, "agent"), [])
    check("recent holds only the 8 newest pages", [r["path"] for r in w["recent"] if "reports" in r["path"]], [])
    check("reports keeps both reports, newest first", [r["title"] for r in w["reports"]], ["Newsletters", "Daily 19"])
    check("a page about reports is not a report", f.is_report_path("wiki/content/agent-reports.md"), False)
    check("a merged research report is one", f.is_report_path("research/topic/merged.md"), True)

print(f"{sum(res)}/{len(res)} passed")
sys.exit(0 if all(res) else 1)
