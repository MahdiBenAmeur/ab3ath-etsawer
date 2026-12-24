import XCTest
import UIKit
import Vision

/// Picks photos in the iPhone's real photo picker, the way a person does, and writes down what it sees.
final class Robot: XCTestCase {
    /// One thing on the screen.
    struct Thing {
        let kind: XCUIElement.ElementType
        let label: String
        let id: String
        let value: String
        let chosen: Bool
        let frame: CGRect
    }

    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    let settings = ProcessInfo.processInfo.environment
    var labFolder = "/tmp/lab"
    var labName = "pick"
    var labPage = ""
    var labCount = 12
    var labStep = 0
    var settingsWay: String?
    let started = Date()
    var allowed: TimeInterval = 1200

    override func setUp() {
        continueAfterFailure = true
        labFolder = settings["OUT"] ?? labFolder
        labName = settings["NAME"] ?? labName
        labPage = settings["PAGE"] ?? labPage
        labCount = Int(settings["PICK"] ?? "") ?? labCount
        allowed = Double(settings["ALLOWED"] ?? "") ?? allowed
    }

    // MARK: writing down

    func say(_ kind: String, _ more: [String: Any] = [:]) {
        var d: [String: Any] = more
        d["kind"] = kind
        d["ms"] = Int(Date().timeIntervalSince1970 * 1000)
        guard let data = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]) else { return }
        let line = (String(data: data, encoding: .utf8) ?? "") + "\n"
        print("ROBOT " + line)
        let path = "\(labFolder)/\(labName).robot.jsonl"
        if !FileManager.default.fileExists(atPath: path) { _ = FileManager.default.createFile(atPath: path, contents: nil, attributes: nil) }
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
    }

    /// A picture of the screen, and if asked, the names of everything on it.
    func look(_ what: String, names: Bool = false) {
        labStep += 1
        let path = "\(labFolder)/\(labName)." + String(format: "%02d", labStep) + "-" + what
        if let jpg = XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.6) { try? jpg.write(to: URL(fileURLWithPath: path + ".jpg")) }
        guard names else { return }
        var text = ""
        for t in things() where !t.label.isEmpty || !t.id.isEmpty {
            text += "\(t.kind.rawValue) '\(t.label)' id '\(t.id)' value '\(t.value)'\(t.chosen ? " CHOSEN" : "") \(Int(t.frame.minX)),\(Int(t.frame.minY)) \(Int(t.frame.width))x\(Int(t.frame.height))\n"
        }
        for w in words() { text += "seen '\(w.label)' \(Int(w.frame.minX)),\(Int(w.frame.minY)) \(Int(w.frame.width))x\(Int(w.frame.height))\n" }
        try? text.write(toFile: path + ".txt", atomically: true, encoding: .utf8)
    }

    // MARK: seeing and touching

    /// Everything on the screen, read in one go. (Asking for things one by one takes seconds each on these machines.)
    func things() -> [Thing] {
        guard let top = try? safari.snapshot() else { return [] }
        var all: [Thing] = []
        var left: [XCUIElementSnapshot] = [top]
        while let s = left.popLast() {
            let v = s.value as? String ?? ""
            all.append(Thing(kind: s.elementType, label: s.label, id: s.identifier, value: v, chosen: s.isSelected, frame: s.frame))
            left.append(contentsOf: s.children.reversed())
        }
        return all
    }

    /// The first of these names that is on the screen.
    func find(_ labels: [String], wait: TimeInterval = 6) -> Thing? {
        let end = Date().addingTimeInterval(wait)
        while true {
            let all = things().filter { $0.frame.width > 4 && $0.frame.height > 4 }
            for l in labels {
                if let t = all.last(where: { $0.label == l && ($0.kind == .button || $0.kind == .cell || $0.kind == .menuItem || $0.kind == .switch) }) { return t }
                if let t = all.last(where: { $0.label == l }) { return t }
            }
            if Date() > end { return nil }
            usleep(300_000)
        }
    }

    /// The words on the screen, read from a picture of it, the way a person reads. Since iOS 26 the picker's menus have no names.
    func words() -> [Thing] {
        guard let picture = XCUIScreen.main.screenshot().image.cgImage else { return [] }
        let size = safari.frame.size
        for level in [VNRequestTextRecognitionLevel.accurate, VNRequestTextRecognitionLevel.fast] {
            let ask = VNRecognizeTextRequest()
            ask.recognitionLevel = level
            ask.usesLanguageCorrection = false
            if ask.responds(to: Selector(("setUsesCPUOnly:"))) { ask.setValue(true, forKey: "usesCPUOnly") } // a simulator has no other
            do {
                try VNImageRequestHandler(cgImage: picture, options: [:]).perform([ask])
            } catch {
                say("cannot read", ["why": "\(error)"])
                continue
            }
            var all: [Thing] = []
            for seen in ask.results ?? [] {
                guard let best = seen.topCandidates(1).first else { continue }
                let b = seen.boundingBox // from 0 to 1, counted from the bottom
                let f = CGRect(x: b.minX * size.width, y: (1 - b.maxY) * size.height, width: b.width * size.width, height: b.height * size.height)
                all.append(Thing(kind: .staticText, label: best.string.trimmingCharacters(in: .whitespaces), id: "seen", value: "", chosen: false, frame: f))
            }
            if !all.isEmpty { return all }
        }
        return []
    }

    func press(_ f: CGRect) {
        safari.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: f.midX, dy: f.midY)).tap()
    }

    @discardableResult func touch(_ labels: [String], wait: TimeInterval = 6) -> Bool {
        guard let t = find(labels, wait: wait) else { say("missing", ["labels": labels]); return false }
        say("tap", ["label": t.label, "frame": "\(t.frame)"])
        press(t.frame)
        return true
    }

    /// The photos on the screen, first to last.
    func photos() -> [CGRect] {
        let screen = safari.frame
        var found: [CGRect] = []
        for t in things() where t.label.hasPrefix("Photo") || t.id.hasPrefix("PXGGridLayout") || t.kind == .image {
            let f = t.frame
            guard f.width > 50, f.width < screen.width * 0.6, f.height > 50, f.minY > screen.height * 0.17, f.maxY < screen.height * 0.9 else { continue }
            if found.contains(where: { abs($0.midX - f.midX) < 20 && abs($0.midY - f.midY) < 20 }) { continue }
            found.append(f)
        }
        return found.sorted { $0.midY != $1.midY ? $0.midY < $1.midY : $0.midX < $1.midX }
    }

    /// How many times the page wrote this down so far.
    func told(_ kind: String) -> Int {
        guard let s = try? String(contentsOfFile: "\(labFolder)/\(labName).jsonl", encoding: .utf8) else { return 0 }
        return s.components(separatedBy: "\"kind\":\"\(kind)\"").count - 1
    }
    /// How many times the page got photos so far.
    func got() -> Int { return told("picked") }

    func until(_ kind: String, _ seconds: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if told(kind) > 0 { return true }; usleep(300_000) }
        return told(kind) > 0
    }

    // MARK: the steps

    @discardableResult func openPage(_ more: String = "", again: Bool = false) -> Bool {
        if again { safari.terminate(); sleep(2) }
        let before = told("page")
        // A simulator that has just started may need more than the minute an app gets to open (iOS 26.5): try again.
        for _ in 0..<4 { safari.activate(); if safari.wait(for: .runningForeground, timeout: 20) { break }; say("Safari is slow") }
        if let u = URL(string: labPage + more) { XCUIDevice.shared.system.open(u) }
        // The old page can still be there while the new one loads. A tap on it opens photos for a page that is about to go.
        let end = Date().addingTimeInterval(120)
        while told("page") == before && Date() < end { usleep(500_000) }
        var loads = 0
        while loads != told("page") && Date() < end { loads = told("page"); sleep(6) }
        let ok = find(["Choose photos", "Share them"], wait: 60) != nil
        if !ok { say("no page"); look("no-page", names: true) }
        return ok
    }

    /// Taps "Choose photos", then "Photo Library", and waits for the photos.
    func openPicker(_ title: String) -> Bool {
        var menu = false
        for _ in 0..<3 { // Safari's own hints can swallow the first tap
            guard touch(["Choose photos"], wait: 20) else { look(title + "-nobutton", names: true); openPage(again: true); continue }
            if touch(["Photo Library"], wait: 8) { menu = true; break }
            look(title + "-nomenu", names: true)
        }
        if !menu { say("no menu"); return false }
        for _ in 0..<30 { if photos().count >= 4 { break }; usleep(700_000) }
        // the picker's note about private access takes the room of a row of photos
        if let x = things().last(where: { $0.label == "Close" && $0.kind == .button && $0.frame.minY > 100 && $0.frame.minY < 300 }) { press(x.frame); sleep(1) }
        return true
    }

    /// The formats are only on the screen while the picker's settings are open.
    func row(_ names: [String]) -> Thing? {
        let kinds: [XCUIElement.ElementType] = [.button, .cell, .menuItem, .switch, .staticText, .other]
        let all = things().filter { $0.frame.width > 4 && $0.frame.height > 4 && kinds.contains($0.kind) }
        for n in names {
            if let t = all.last(where: { $0.label == n }) { return t }
            if let t = all.last(where: { $0.label.hasPrefix(n + ",") || $0.label.hasPrefix(n + "\n") }) { return t }
        }
        let read = words()
        for n in names { if let t = read.last(where: { $0.label == n }) { return t } }
        return nil
    }
    func settingsOpen() -> Bool { return row(["Most Compatible", "Format", "Photo Format"]) != nil }

    /// Opens the picker's settings: by a button named Options, by the menu in the bottom left corner, or by the pill in the middle.
    func openSettings(_ title: String, _ way: String) -> Bool {
        if way == "button" {
            guard touch(["Options"], wait: 1) else { return false }
        } else if way == "menu" {
            guard touch(["Sort and Filter", "More", "Filter"], wait: 1) else { return false }
        } else {
            let s = safari.frame
            guard let p = things().last(where: { $0.kind == .button && $0.frame.midY > s.height * 0.8 && $0.frame.width > 60 && ($0.label.contains("Photo") || $0.label.contains("Location")) }) else { say("missing", ["labels": ["the pill"]]); return false }
            say("tap", ["label": p.label, "frame": "\(p.frame)"])
            press(p.frame)
        }
        sleep(2)
        look(title + "-" + way, names: true)
        if settingsOpen() { return true }
        if way == "button" { return false }
        let named = things().last(where: { $0.label.hasPrefix("Options") && $0.frame.width > 4 && $0.frame.height > 4 })
        guard let t = named ?? words().last(where: { $0.label == "Options" || $0.label.hasPrefix("Options ") }) else { say("missing", ["labels": ["something with options"]]); return false }
        say("tap", ["label": t.label, "frame": "\(t.frame)"])
        press(t.frame)
        sleep(2)
        look(title + "-" + way + "-options", names: true)
        return settingsOpen()
    }

    /// Looks behind each of the picker's buttons once, to learn where its settings are.
    func explore() {
        say("run", ["name": "explore"])
        for way in ["menu", "button", "pill"] where settingsWay == nil {
            guard openPicker("explore") else { return }
            if way == "menu" { look("explore-grid", names: true) }
            let there = openSettings("explore", way)
            say("way", ["way": way, "there": there])
            if there { settingsWay = way }
            openPage(again: true)
        }
    }

    /// Opens the picker's settings, and chooses a format there if one is given.
    func options(_ title: String, _ name: String?) -> Bool {
        guard let way = settingsWay, openSettings(title, way) else { return false }
        if let f = name {
            if row([f]) == nil, let r = row(["Format", "Photo Format"]) { say("tap", ["label": r.label]); press(r.frame); sleep(2); look(title + "-format", names: true) }
            guard let t = row([f]) else { say("missing", ["labels": [f]]); return false }
            say("tap", ["label": t.label, "frame": "\(t.frame)"])
            press(t.frame)
            sleep(1)
            look(title + "-set", names: true)
        }
        let s = safari.frame
        for k in 0..<5 { // back to the photos, whatever this version calls the button
            if !settingsOpen() { return true }
            let buttons = things().filter { $0.kind == .button && $0.id != "Add" && $0.id != "Cancel" && $0.frame.width > 32 }
            if k == 0 { look(title + "-leaving", names: true) }
            if k < 2, let b = buttons.last(where: { ["Done", "Back", "Close", "Dismiss", "Options"].contains($0.label) }) { say("tap", ["label": b.label, "id": b.id]); press(b.frame) }
            else if k < 2, let b = words().last(where: { ["Done", "Back"].contains($0.label) }) { say("tap", ["label": b.label, "id": b.id]); press(b.frame) }
            else if k == 2, let b = corner(), b.id != "Add" { say("tap", ["label": b.label, "id": b.id]); press(b.frame) }
            else if k == 3 { safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.1, thenDragTo: safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97))) }
            else { press(CGRect(x: s.midX - 60, y: s.height * 0.11, width: 20, height: 20)) }
            sleep(2)
        }
        look(title + "-stuck", names: true)
        return true
    }

    /// The button in the top right corner.
    func corner() -> Thing? {
        let s = safari.frame
        return things().filter { $0.kind == .button && $0.frame.midX > s.width * 0.75 && $0.frame.midY < s.height * 0.25 && $0.frame.width > 10 }.max { $0.frame.midX < $1.frame.midX }
    }

    /// Picks some of the photos on the screen, starting at one of them. (A photo that was picked before comes faster the next time.)
    func pick(_ title: String, count: Int, from first: Int = 0, format name: String? = nil) {
        guard Date().timeIntervalSince(started) < allowed else { say("no time left", ["run": title]); return }
        say("run", ["name": title])
        guard openPicker(title) else { return }
        if name != nil && !options(title, name) { say("no options button"); look(title + "-nooptions", names: true); openPage(again: true); return }
        var cells = photos()
        if cells.isEmpty && name != nil { // iOS 27.2 names no photos any more after its settings were open. It remembers the choice: close the picker, open it again
            look(title + "-nameless")
            if let x = find(["Cancel", "Close"], wait: 2) { press(x.frame) } else { press(CGRect(x: 28, y: 90, width: 20, height: 20)) }
            sleep(2)
            guard openPicker(title) else { return }
            cells = photos()
        }
        look(title + "-grid", names: cells.isEmpty)
        if cells.isEmpty { say("no photos"); openPage(again: true); return }
        let mine = cells.dropFirst(first).prefix(count)
        for f in mine { press(f) }
        say("chosen", ["cells": cells.count, "chosen": mine.count, "from": first])
        look(title + "-chosen", names: true)
        let before = got()
        var add = find(["Add", "Done", "Choose", "Confirm", "Select", "Add Photos", "checkmark"], wait: 3)
        if add == nil { add = corner() }
        guard let button = add else { say("no add button"); look(title + "-noadd", names: true); openPage(again: true); return }
        say("add", ["label": button.label, "id": button.id, "frame": "\(button.frame)", "run": title])
        press(button.frame)
        let start = Date()
        var k = 0
        while got() == before && Date().timeIntervalSince(start) < 200 {
            if k == 4 || k == 24 { look(title + "-waiting") } // reading the names would slow the phone down while it is being timed
            k += 1
            usleep(150_000)
        }
        let came = got() - before
        say("back", ["run": title, "seconds": Date().timeIntervalSince(start), "got": came])
        sleep(1)
        look(title + "-after", names: came == 0)
        if came == 0 { openPage(again: true) }
    }

    /// The share sheet is open: taps "A friend" (FriendShare, it stands in for WhatsApp) and reads there how many photos arrived. nil: it is not in the list.
    func give(_ title: String) -> String? {
        sleep(4)
        look(title + "-sheet", names: true)
        let wide = safari.frame.width
        var friend: CGRect?
        for turn in 0..<6 {
            if turn == 3, let more = things().last(where: { $0.label == "More" && $0.frame.width > 4 && $0.frame.midX < wide }) { press(more.frame); sleep(3); look(title + "-more", names: true); continue }
            if let t = things().last(where: { $0.label == "A friend" && $0.frame.width > 4 && $0.frame.midX > 0 && $0.frame.midX < wide }) { friend = t.frame; break }
            let seen = words()
            if let t = seen.last(where: { $0.label.hasPrefix("A friend") }) { friend = t.frame; break }
            // the apps are a row that goes on to the right
            guard let app = seen.last(where: { ["Messages", "Mail", "Reminders", "Notes", "Journal", "Freeform", "More"].contains($0.label) }) else { usleep(900_000); continue }
            let zero = safari.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
            zero.withOffset(CGVector(dx: wide * 0.9, dy: app.frame.midY)).press(forDuration: 0.05, thenDragTo: zero.withOffset(CGVector(dx: wide * 0.25, dy: app.frame.midY)))
            sleep(1)
        }
        guard let place = friend else { look(title + "-no-friend", names: true); return nil }
        press(place)
        let end = Date().addingTimeInterval(60)
        while Date() < end {
            let seen = words().map { $0.label }
            if seen.contains(where: { $0.contains("arrived") }) { look(title + "-friend"); return seen.filter { $0.contains("arrived") || $0.contains("open") || $0.contains("KB") }.joined(separator: ", ") }
            usleep(400_000)
        }
        look(title + "-friend-silent", names: true)
        return "nothing said"
    }

    /// WhatsApp takes 30 photos from the share sheet. What does an iPhone do with 31, or 45?
    func shareMany(_ list: [Int]) {
        for n in list {
            guard Date().timeIntervalSince(started) < allowed else { say("no time left", ["run": "\(n)"]); return }
            say("run", ["name": "\(n) photos"])
            let before = told("ready"), shared = told("share")
            guard openPage("&n=\(n)", again: true) else { continue }
            let end = Date().addingTimeInterval(60)
            while told("ready") == before && Date() < end { usleep(300_000) }
            guard touch(["Share them"], wait: 20) else { look("\(n)-nobutton", names: true); continue }
            while told("share") == shared && Date() < end { usleep(300_000) }
            say("friend", ["got": give("\(n)") ?? "not in the list", "shared": n])
        }
        say("finished", ["seconds": Date().timeIntervalSince(started)])
    }

    /// The phone closes the page, in three ways. Are the photos back each time, without choosing them again? And can they be sent?
    func comesBack() {
        func back(_ what: String, _ act: () -> Void) {
            let before = told("scanned"), start = Date()
            act()
            while told("scanned") == before && Date().timeIntervalSince(start) < 60 { usleep(200_000) }
            say("comes back", ["after": what, "came": told("scanned") > before, "seconds": Date().timeIntervalSince(start)])
            sleep(2)
            look("back-" + what, names: true)
        }
        safari.activate()
        sleep(2)
        back("page-killed") {
            let ask = "\(labFolder)/\(labName).kill" // the Mac does it (lab/pick.sh)
            _ = FileManager.default.createFile(atPath: ask, contents: nil, attributes: nil)
            for _ in 0..<30 where FileManager.default.fileExists(atPath: ask) { usleep(300_000) }
            safari.activate()
        }
        back("safari-closed") {
            safari.terminate()
            sleep(2)
            safari.activate()
            if let u = URL(string: labPage) { XCUIDevice.shared.system.open(u) }
        }
        back("other-page") {
            guard touch(["Settings"]) else { return }
            sleep(2)
            guard touch(["Privacy, terms and credits", "Privacy"]) else { look("no-link", names: true); return }
            sleep(4)
            guard touch(["ab3ath"]) else { look("no-way-back", names: true); return }
        }
        let shared = told("share")
        guard let send = things().first(where: { $0.kind == .button && $0.label.hasPrefix("Send ") && $0.label.contains("photo") }) else { say("missing", ["labels": ["Send, after coming back"]]); return }
        press(send.frame)
        let end = Date().addingTimeInterval(25)
        while told("share") == shared && Date() < end { usleep(300_000) }
        say("friend", ["got": give("again") ?? "not in the list", "after": "coming back"])
        if let save = things().last(where: { $0.label.hasPrefix("Save") && $0.label.contains("Image") }) { press(save.frame); sleep(4); say("saved", ["label": save.label]) }
        look("again-after", names: true)
    }

    /// The real app from start to end, the way a person uses it: choose photos, see who is in them, send one person theirs.
    func useTheApp() {
        say("ready", ["came": until("ready", 200)])
        look("app-home", names: true)
        settingsWay = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 26 ? "menu" : "button"
        pick("app", count: labCount, format: settings["FORMAT"] ?? "Current")
        guard got() > 0 else { return }
        say("scanned", ["came": until("scanned", 300)])
        sleep(2)
        look("app-results", names: true)
        guard let send = things().first(where: { $0.kind == .button && $0.label.hasPrefix("Send ") && $0.label.contains("photo") }) else { say("missing", ["labels": ["Send"]]); return }
        for _ in 0..<3 { // when a photo needs a copy first, the phone may want a second tap
            say("tap", ["label": send.label, "frame": "\(send.frame)"])
            press(send.frame)
            if until("share", 25) { break }
        }
        let got = give("app")
        say("friend", ["got": got ?? "not in the list"])
        if got != nil { say("shared", ["came": until("shared", 30)]); sleep(2); look("app-after", names: true); comesBack(); return }
        let sheet = things().map { $0.label }.filter { !$0.isEmpty } + words().map { $0.label }
        say("sheet", ["says": Array(sheet.filter { $0.contains("Photo") || $0.contains("Image") || $0.contains("Copy") || $0.contains("JPEG") }.prefix(12))])
        // "Save 5 Images": the phone itself has to accept them as photos
        if let save = things().last(where: { $0.label.hasPrefix("Save") && $0.label.contains("Image") }) ?? words().last(where: { $0.label.hasPrefix("Save") && $0.label.contains("Image") }) {
            say("tap", ["label": save.label])
            press(save.frame)
            sleep(5)
            look("app-saved", names: true)
        }
        say("shared", ["came": told("shared") > 0, "ended": told("share-ended") > 0])
        comesBack()
    }

    func testPicking() {
        if let list = settings["SHARE"], !list.isEmpty { shareMany(list.split(separator: ",").compactMap { Int($0) }); return }
        guard openPage() else { return }
        if settings["APP"] == "1" { useTheApp(); say("finished", ["seconds": Date().timeIntervalSince(started)]); return }
        settingsWay = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 26 ? "menu" : "button" // found out by explore()
        let half = labCount / 2 // two halves, so that both ways get photos nobody has picked before
        pick("automatic", count: half)
        pick("current", count: half, from: half, format: "Current")
        if got() < 2 { settingsWay = nil; explore(); pick("current", count: half, from: half, format: "Current") }
        pick("remembered", count: half)
        openPage(again: true)
        pick("restarted", count: half, from: half)
        pick("automatic-set", count: half, from: half, format: "Automatic")
        pick("automatic-again", count: half, from: half)
        say("finished", ["seconds": Date().timeIntervalSince(started)])
    }
}
