// Shared by every hivey pet (compiled next to its main.swift by build.sh): the hivey watcher,
// which turns one look at hivey into events each pet acts out with its own moves, and the
// pet switcher behind the "Switch pet" menu.

import AppKit


/// What the pet should act out after one look at hivey
enum HiveyEvent: Equatable {
    case launched(String)        // a new swarm or agent → assign
    case needsYou([String])      // agents waiting for the user → listen + say
    case finished(String)        // an agent went from working to idle/done → complete
    case message(fromHuman: Bool, replyFrom: String?, text: String)   // replyFrom: an agent writing to the user
}

/// One look at hivey: every agent's status ("slug/key" → status) and every swarm
struct HiveySnapshot {
    var swarms: Set<String> = []
    var status: [String: String] = [:]
    var names: [String: String] = [:]   // "slug/key" → how the pet calls it

    init(swarmList: [String: Any]) {
        for swarm in swarmList["swarms"] as? [[String: Any]] ?? [] {
            guard let slug = swarm["slug"] as? String else { continue }
            swarms.insert(slug)
            let solo = swarm["solo"] as? Bool ?? false
            for agent in swarm["agents"] as? [[String: Any]] ?? [] {
                guard let key = agent["key"] as? String, agent["role"] as? String != "script" else { continue }
                let id = "\(slug)/\(key)"
                status[id] = agent["status"] as? String ?? "gone"
                names[id] = solo ? slug : "\(slug) \(key)"
            }
        }
    }

    var working: Int { status.values.filter { $0 == "working" }.count }
    var idle: Int { status.values.filter { ["idle", "done", "blocked"].contains($0) }.count }

    /// Changes since `old` worth a reaction; nothing on the first look
    func events(since old: HiveySnapshot?) -> [HiveyEvent] {
        guard let old else { return [] }
        var events: [HiveyEvent] = swarms.subtracting(old.swarms).sorted().map { .launched($0) }
        var waiting: [String] = []
        for (id, now) in status.sorted(by: { $0.key < $1.key }) {
            let before = old.status[id]
            if now == "blocked" && before != "blocked" { waiting.append(names[id] ?? id) }
            if before == "working" && (now == "idle" || now == "done") { events.append(.finished(names[id] ?? id)) }
        }
        if !waiting.isEmpty { events.append(.needsYou(waiting)) }
        return events
    }
}

/// Watches the default hivey session by polling its CLI every 2s (off the main thread).
/// No hivey, or no hivey server running: it waits quietly and never starts one.
final class HiveyWatcher {
    var onUpdate: ((HiveySnapshot, [HiveyEvent]) -> Void)?
    /// The last hivey window on this computer closed (after one had been open): the pet goes
    /// too, and comes back when a window opens (`hivey pet show`).
    var onLastWindowClosed: (() -> Void)?
    private var sawWindow = false
    private var emptyLooks = 0
    private(set) var hiveyPath: String?
    private var last: HiveySnapshot?
    private var lastMessageTs: Double?
    private let queue = DispatchQueue(label: "com.hivey.h.watch")
    private var timer: DispatchSourceTimer?
    private let vars = ProcessInfo.processInfo.environment
    private var debug: Bool { vars["HIVEY_H_DEBUG"] != nil }

    func findHivey() -> String? {
        var candidates = [vars["HIVEY_BIN"], NSHomeDirectory() + "/.local/bin/hivey",
                          "/opt/homebrew/bin/hivey", "/usr/local/bin/hivey"].compactMap { $0 }
        candidates += (vars["PATH"] ?? "").split(separator: ":").map { "\($0)/hivey" }
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    func start() {
        stop()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 1, repeating: 2)
        t.setEventHandler { [weak self] in self?.poll() }
        t.resume()
        timer = t
    }

    func stop() {
        timer?.cancel()
        timer = nil
        queue.async { [weak self] in
            self?.last = nil
            self?.lastMessageTs = nil
        }
    }

    private func run(_ args: [String]) -> [String: Any]? {
        guard let hiveyPath else { return nil }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: hiveyPath)
        p.arguments = args
        p.currentDirectoryURL = URL(fileURLWithPath: "/")
        // Not a pane of any swarm: hivey answers for all swarms of the default session
        p.environment = vars.filter { !$0.key.hasPrefix("HERDR_") && !$0.key.hasPrefix("HIVEY_") }
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// hivey windows open on this computer: `~/.hivey/windows/<pid>` of a live process (a
    /// window that crashed leaves its file behind; it's removed here)
    static func openWindows() -> Int {
        let dir = NSHomeDirectory() + "/.hivey/windows"
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return 0 }
        var open = 0
        for name in names {
            guard let pid = Int32(name) else { continue }
            if kill(pid, 0) == 0 || errno == EPERM {
                open += 1
            } else {
                try? FileManager.default.removeItem(atPath: dir + "/" + name)
            }
        }
        return open
    }

    /// Three empty looks in a row (~6s) count as closed: a reattach or `hivey update` reopens
    /// windows within that time.
    private func checkWindows() {
        if Self.openWindows() > 0 {
            sawWindow = true
            emptyLooks = 0
            return
        }
        guard sawWindow else { return }
        emptyLooks += 1
        if emptyLooks >= 3 {
            sawWindow = false
            emptyLooks = 0
            if debug { FileHandle.standardError.write(Data("hivey pet: last hivey window closed\n".utf8)) }
            DispatchQueue.main.async { [weak self] in self?.onLastWindowClosed?() }
        }
    }

    private func poll() {
        checkWindows()
        if hiveyPath == nil { hiveyPath = findHivey() }
        guard let list = run(["swarm", "list", "--json"]) else {
            // hivey gone or its server stopped: start fresh when it's back (no replay of old events)
            if last != nil { report(HiveySnapshot(swarmList: [:]), []) }
            last = nil
            lastMessageTs = nil
            return
        }
        let snapshot = HiveySnapshot(swarmList: list)
        var events = snapshot.events(since: last)
        let firstLook = last == nil
        last = snapshot

        let records = run(["msg", "log", "--limit", "40", "--json"])?["records"] as? [[String: Any]] ?? []
        let messages = records.filter { $0["ev"] as? String == "msg" }
        let newest = messages.compactMap { $0["ts"] as? Double }.max() ?? 0
        if !firstLook, let since = lastMessageTs {
            for message in messages where (message["ts"] as? Double ?? 0) > since {
                let from = message["from"] as? String ?? ""
                let toHuman = message["to"] as? String == "human"
                events.append(.message(fromHuman: from == "human",
                                       replyFrom: toHuman && from != "human" ? speaker(from, swarm: message["log"] as? String) : nil,
                                       text: message["text"] as? String ?? ""))
            }
        }
        lastMessageTs = max(newest, lastMessageTs ?? 0)
        report(snapshot, events)
    }

    /// How the pet names a message's sender: "swarm/agent" → "agent" in its swarm, solo → its slug
    private func speaker(_ from: String, swarm: String?) -> String {
        let parts = from.split(separator: "/").map(String.init)
        let slug = parts.count == 2 ? parts[0] : (swarm ?? "")
        let key = parts.last ?? from
        if key == slug || slug.isEmpty { return key }
        return last?.names["\(slug)/\(key)"] ?? "\(slug) \(key)"
    }

    private func report(_ snapshot: HiveySnapshot, _ events: [HiveyEvent]) {
        if debug && !events.isEmpty {
            FileHandle.standardError.write(Data("hivey pet: \(snapshot.working) working, \(snapshot.idle) idle: \(events)\n".utf8))
        }
        DispatchQueue.main.async { [weak self] in self?.onUpdate?(snapshot, events) }
    }
}


// MARK: - Switching pets

/// The hivey pets (folders under pets/ in the hivey repo); `hivey pet use <id>` swaps them.
let hiveyPets: [(id: String, name: String)] = [
    ("hivey-dot", "Hivey System"),
    ("hivey-prompt", "Hivey Prompt"),
    ("hivey-h", "Hivey"),
]

/// "Switch pet ▸" and "Turn off pet" for a pet's right-click menu. Both run the hivey CLI
/// (`hivey pet use <id>` / `hivey pet off`), which builds, swaps and remembers the choice.
final class PetSwitcher: NSObject {
    private let current: String
    private let say: (String) -> Void
    private let turnOffHere: () -> Void

    /// `say`: the pet announces the switch; `turnOffHere`: what "Turn off" does without hivey
    init(current: String, say: @escaping (String) -> Void, turnOffHere: @escaping () -> Void) {
        self.current = current
        self.say = say
        self.turnOffHere = turnOffHere
    }

    func addItems(to menu: NSMenu) {
        let switchItem = NSMenuItem(title: "Switch pet", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        for pet in hiveyPets {
            let item = submenu.addItem(withTitle: pet.name, action: #selector(choose(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = pet.id
            item.state = pet.id == current ? .on : .off
        }
        switchItem.submenu = submenu
        menu.addItem(switchItem)
        menu.addItem(withTitle: "Turn off pet", action: #selector(turnOff), keyEquivalent: "").target = self
    }

    @objc private func choose(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String, id != current else { return }
        let name = hiveyPets.first { $0.id == id }?.name ?? id
        guard runHivey(["pet", "use", id]) else { say("I need hivey to switch pets."); return }
        say("Switching to \(name)…")   // hivey quits this pet once the new one is ready
    }

    @objc private func turnOff() {
        if !runHivey(["pet", "off"]) { turnOffHere() }
    }
}

/// Runs `hivey <args>` detached (it may outlive this pet); false when hivey isn't installed.
func runHivey(_ args: [String]) -> Bool {
    guard let hivey = HiveyWatcher().findHivey() else { return false }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: hivey)
    p.arguments = args
    p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
    // What happened lands in ~/.hivey/pet.log (a switch builds for a minute; errors matter)
    let log = URL(fileURLWithPath: NSHomeDirectory() + "/.hivey/pet.log")
    try? FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
    if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil) }
    if let handle = try? FileHandle(forWritingTo: log) {
        handle.seekToEndOfFile()
        handle.write(Data("\n\(Date()) hivey \(args.joined(separator: " "))\n".utf8))
        p.standardOutput = handle
        p.standardError = handle
    } else {
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
    }
    return (try? p.run()) != nil
}

// MARK: - What a click on the pet does

/// The pet's click action, picked in its right-click menu (On click ▸) and kept per pet.
enum PetClick: String, CaseIterable {
    /// Bring up the agent fleet: the hivey desktop app (or, without it, the fleet page in Chrome)
    case fleet
    /// The chat box above the pet (`HiveyChat`)
    case chat

    var title: String {
        switch self {
        case .fleet: return "Open agent fleet"
        case .chat: return "Open chat box"
        }
    }

    static var current: PetClick {
        get { UserDefaults.standard.string(forKey: "clickAction").flatMap(PetClick.init) ?? .fleet }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "clickAction") }
    }
}

/// "Open agent fleet", "Chat with hivey" and "On click ▸" for a pet's right-click menu, and the
/// click itself. The fleet runs `hivey agent-map fleet`, which reloads and fronts an open fleet
/// tab in Chrome or opens one.
final class PetClickMenu: NSObject {
    private let chat: () -> Void
    private let say: (String) -> Void
    private var choiceItems: [NSMenuItem] = []

    /// `chat`: open/close the chat box; `say`: a bubble line from the pet
    init(chat: @escaping () -> Void, say: @escaping (String) -> Void) {
        self.chat = chat
        self.say = say
    }

    func click() {
        switch PetClick.current {
        case .fleet: openFleet()
        case .chat: chat()
        }
    }

    func addItems(to menu: NSMenu) {
        menu.addItem(withTitle: "Open agent fleet", action: #selector(fleetItem), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Chat with hivey", action: #selector(chatItem), keyEquivalent: "").target = self
        let onClick = NSMenuItem(title: "On click", action: nil, keyEquivalent: "")
        let submenu = NSMenu()
        for action in PetClick.allCases {
            let item = submenu.addItem(withTitle: action.title, action: #selector(choose(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = action.rawValue
            item.state = action == PetClick.current ? .on : .off
            choiceItems.append(item)
        }
        onClick.submenu = submenu
        menu.addItem(onClick)
    }

    func openFleet() {
        guard runHivey(["agent-map", "fleet"]) else { say("I need hivey to open the fleet."); return }
        say("Opening the agent fleet…")
    }

    @objc private func fleetItem() { openFleet() }
    @objc private func chatItem() { chat() }

    @objc private func choose(_ item: NSMenuItem) {
        guard let raw = item.representedObject as? String, let action = PetClick(rawValue: raw) else { return }
        PetClick.current = action
        for choice in choiceItems { choice.state = choice.representedObject as? String == raw ? .on : .off }
    }
}

/// What the pet says when an agent writes to the user: the hivey agent's own words (it's the
/// chat partner of the pet's chat box), "<agent> replied." for everyone else
func replyLine(from agent: String, text: String) -> String {
    guard agent == "hivey" else { return "\(agent) replied." }
    let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ")
    return flat.count > 180 ? String(flat.prefix(177)) + "…" : flat
}

// MARK: - Chat with the hivey agent

/// Click the pet: a small chat box above it. Enter sends the text to the hivey agent
/// (`hivey msg send hivey/master`, from `human`); its answer comes back as a hivey message to
/// `human`, which the pet shows in its bubble and says aloud. Esc, Enter, clicking the pet again
/// or clicking in another app closes it.
final class HiveyChat: NSObject, NSTextFieldDelegate {
    /// Feedback through the pet's bubble: (text, aloud)
    var say: ((String, Bool) -> Void)?
    /// The message went out: the pet leans in to listen
    var onSent: (() -> Void)?
    private var panel: ChatPanel?
    private let field = NSTextField()
    /// Clicks in other apps close the box (clicks on the pet toggle it themselves)
    private var outsideClicks: Any?
    private static let mint = NSColor(srgbRed: 0.56, green: 0.94, blue: 0.8, alpha: 1)

    func toggle(above pet: NSWindow) {
        if let panel, panel.isVisible { close(); return }
        open(above: pet)
    }

    private func open(above pet: NSWindow) {
        let size = NSSize(width: 320, height: 40)
        let p = panel ?? makePanel(size: size)
        panel = p
        // Above the pet, kept on its screen
        var origin = NSPoint(x: pet.frame.midX - size.width / 2, y: pet.frame.maxY + 4)
        if let screen = pet.screen?.visibleFrame {
            origin.x = min(max(origin.x, screen.minX + 4), screen.maxX - size.width - 4)
            if origin.y + size.height > screen.maxY { origin.y = pet.frame.minY - size.height - 4 }
        }
        p.setFrameOrigin(origin)
        field.stringValue = ""
        NSApp.activate(ignoringOtherApps: true)
        p.makeKeyAndOrderFront(nil)
        p.makeFirstResponder(field)
        if outsideClicks == nil {
            outsideClicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
                self?.close()
            }
        }
    }

    func close() {
        panel?.orderOut(nil)
        if let monitor = outsideClicks {
            NSEvent.removeMonitor(monitor)
            outsideClicks = nil
        }
    }

    private func makePanel(size: NSSize) -> ChatPanel {
        let p = ChatPanel(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.borderless], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.level = .floating
        p.hasShadow = true
        p.collectionBehavior = [.canJoinAllSpaces, .ignoresCycle]

        // Terminal-style box: dark ink, mint edge (like the speech bubble)
        let box = NSView(frame: NSRect(origin: .zero, size: size))
        box.wantsLayer = true
        box.layer?.backgroundColor = NSColor(srgbRed: 0.067, green: 0.082, blue: 0.094, alpha: 1).cgColor
        box.layer?.cornerRadius = 8
        box.layer?.borderWidth = 1.2
        box.layer?.borderColor = Self.mint.cgColor

        let prompt = NSTextField(labelWithString: ">")
        prompt.font = .monospacedSystemFont(ofSize: 13, weight: .bold)
        prompt.textColor = Self.mint
        prompt.frame = NSRect(x: 12, y: 11, width: 14, height: 18)
        box.addSubview(prompt)

        field.frame = NSRect(x: 28, y: 10, width: size.width - 40, height: 20)
        field.font = .monospacedSystemFont(ofSize: 12, weight: .medium)
        field.textColor = NSColor(srgbRed: 0.9, green: 0.96, blue: 0.93, alpha: 1)
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.placeholderAttributedString = NSAttributedString(
            string: "message hivey…  ↵ send · esc close",
            attributes: [.foregroundColor: NSColor(white: 1, alpha: 0.35),
                         .font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)])
        field.delegate = self
        box.addSubview(field)
        p.contentView = box
        return p
    }

    // Enter sends, Esc closes
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        if selector == #selector(NSResponder.insertNewline(_:)) {
            let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            close()
            if !text.isEmpty { send(text) }
            return true
        }
        if selector == #selector(NSResponder.cancelOperation(_:)) {
            close()
            return true
        }
        return false
    }

    private func send(_ text: String) {
        guard let hivey = HiveyWatcher().findHivey() else {
            say?("I need hivey to talk to the hivey agent.", false)
            return
        }
        onSent?()
        say?("Sent to hivey.", false)
        // From the user, not from whichever pane started this pet
        let vars = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("HERDR_") && !$0.key.hasPrefix("HIVEY_") }
        DispatchQueue.global().async { [weak self] in
            let p = Process()
            p.executableURL = URL(fileURLWithPath: hivey)
            p.arguments = ["msg", "send", "hivey/master", text]
            p.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
            p.environment = vars
            let err = Pipe()
            p.standardOutput = FileHandle.nullDevice
            p.standardError = err
            var ok = false
            if (try? p.run()) != nil {
                p.waitUntilExit()
                ok = p.terminationStatus == 0
            }
            let detail = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            DispatchQueue.main.async {
                guard !ok else { return }
                let reason = detail.contains("server_not_running") || detail.contains("no herdr server")
                    ? "hivey isn't running." : "the hivey agent isn't set up (hivey home setup)."
                self?.say?("Couldn't send: \(reason)", false)
            }
        }
    }
}

/// A borderless panel that can take the keyboard
final class ChatPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

/// The process that speaks a pet's line (the text goes to its stdin): `hivey voice say`, so the
/// pet uses the provider, voice and quiet hours from hivey settings → voice and waits its turn
/// behind the Claude Code hook; plain `say` when hivey isn't installed. `interruptible`: whether
/// terminating it stops the speech (hivey's speaker is its child, so it is not).
func speechProcess() -> (process: Process, interruptible: Bool) {
    let p = Process()
    if let hivey = HiveyWatcher().findHivey() {
        p.executableURL = URL(fileURLWithPath: hivey)
        p.arguments = ["voice", "say"]
        return (p, false)
    }
    p.executableURL = URL(fileURLWithPath: "/usr/bin/say")
    if let voice = UserDefaults.standard.string(forKey: "voice") { p.arguments = ["-v", voice] }
    return (p, true)
}
