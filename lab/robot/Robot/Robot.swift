import XCTest
import UIKit

/// Picks photos in the iPhone's real photo picker, the way a person does, and writes down what it sees.
final class Robot: XCTestCase {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    let env = ProcessInfo.processInfo.environment
    var out = "/tmp/lab"
    var name = "pick"
    var page = ""
    var want = 12
    var step = 0

    override func setUp() {
        continueAfterFailure = true
        out = env["OUT"] ?? out
        name = env["NAME"] ?? name
        page = env["PAGE"] ?? page
        want = Int(env["PICK"] ?? "") ?? want
    }

    func say(_ kind: String, _ more: [String: Any] = [:]) {
        var d: [String: Any] = more
        d["kind"] = kind
        d["ms"] = Int(Date().timeIntervalSince1970 * 1000)
        guard let data = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]) else { return }
        let line = (String(data: data, encoding: .utf8) ?? "") + "\n"
        print("ROBOT " + line)
        let path = "\(out)/\(name).robot.jsonl"
        if !FileManager.default.fileExists(atPath: path) { _ = FileManager.default.createFile(atPath: path, contents: nil, attributes: nil) }
        if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
    }

    func look(_ what: String, tree: Bool = false) {
        step += 1
        let path = "\(out)/\(name)." + String(format: "%02d", step) + "-" + what
        if let jpg = XCUIScreen.main.screenshot().image.jpegData(compressionQuality: 0.6) { try? jpg.write(to: URL(fileURLWithPath: path + ".jpg")) }
        if tree { try? safari.debugDescription.write(toFile: path + ".txt", atomically: true, encoding: .utf8) }
    }

    func find(_ labels: [String], wait: TimeInterval = 6) -> XCUIElement? {
        let end = Date().addingTimeInterval(wait)
        while true {
            for l in labels {
                for q in [safari.buttons, safari.cells, safari.staticTexts, safari.switches, safari.otherElements] {
                    let e = q[l].firstMatch
                    if e.exists && e.frame.width > 0 { return e }
                }
            }
            if Date() > end { return nil }
            usleep(200_000)
        }
    }

    func press(_ f: CGRect) {
        safari.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: f.midX, dy: f.midY)).tap()
    }

    @discardableResult func tap(_ labels: [String], wait: TimeInterval = 6) -> Bool {
        guard let e = find(labels, wait: wait) else { say("missing", ["labels": labels]); return false }
        say("tap", ["label": e.label, "frame": "\(e.frame)"])
        press(e.frame)
        return true
    }

    /// The photos on screen.
    func photos() -> [CGRect] {
        let screen = safari.frame
        for q in [safari.images, safari.cells, safari.buttons, safari.otherElements] {
            let m = q.matching(NSPredicate(format: "label BEGINSWITH[c] 'Photo' OR identifier BEGINSWITH 'PXGGridLayout'"))
            if m.count < 4 { continue }
            var found: [CGRect] = []
            for e in m.allElementsBoundByIndex {
                let f = e.frame
                if f.width > 50 && f.width < screen.width * 0.6 && f.height > 50 && f.minY > screen.height * 0.17 && f.maxY < screen.height * 0.9 { found.append(f) }
            }
            if found.count >= 4 { return found }
        }
        return []
    }

    /// How many times the page got photos so far.
    func got() -> Int {
        guard let s = try? String(contentsOfFile: "\(out)/\(name).jsonl", encoding: .utf8) else { return 0 }
        return s.components(separatedBy: "\"kind\":\"picked\"").count - 1
    }

    func open(_ more: String = "") -> Bool {
        safari.activate()
        if let u = URL(string: page + more) { XCUIDevice.shared.system.open(u) }
        let ok = safari.webViews.buttons["Choose photos"].firstMatch.waitForExistence(timeout: 40)
        if !ok { say("no page"); look("no-page", tree: true) }
        return ok
    }

    func options(_ run: String, _ format: String?) -> Bool {
        guard find(["Options"], wait: 2) != nil else { return false }
        tap(["Options"]); sleep(2); look(run + "-options", tree: true)
        if let f = format {
            if find([f], wait: 1) == nil { tap(["Format"], wait: 2); sleep(1); look(run + "-format", tree: true) }
            tap([f], wait: 2); sleep(1); look(run + "-set", tree: true)
        }
        if !tap(["Done", "Close", "Back"], wait: 2) { look(run + "-stuck", tree: true) }
        sleep(1)
        return true
    }

    func pick(_ run: String, count: Int, format: String? = nil, show: Bool = false) {
        say("run", ["name": run])
        guard safari.webViews.buttons["Choose photos"].firstMatch.waitForExistence(timeout: 20) else { say("no button"); look(run + "-nobutton", tree: true); return }
        safari.webViews.buttons["Choose photos"].firstMatch.tap()
        guard tap(["Photo Library"], wait: 10) else { look(run + "-nomenu", tree: true); return }
        var cells: [CGRect] = []
        for _ in 0..<20 { cells = photos(); if cells.count >= 4 { break }; usleep(700_000) }
        look(run + "-grid", tree: run == "automatic" || cells.isEmpty)
        if cells.isEmpty { say("no photos"); return }
        var seen = !(format != nil || show)
        if !seen { seen = options(run, format) }
        cells = photos()
        for f in cells.prefix(count) { press(f) }
        say("chosen", ["cells": cells.count, "chosen": min(count, cells.count)])
        look(run + "-chosen", tree: run == "automatic")
        if !seen { seen = options(run, format) }
        if !seen { say("no options button"); look(run + "-nooptions", tree: true) }
        let before = got()
        guard let add = find(["Add", "Done", "Choose", "Confirm", "Select", "Add Photos"], wait: 4) else { say("no add button"); look(run + "-noadd", tree: true); return }
        let f = add.frame
        say("add", ["label": add.label, "frame": "\(f)", "run": run])
        press(f)
        let start = Date()
        var k = 0
        while got() == before && Date().timeIntervalSince(start) < 240 { if k == 4 || k == 20 { look(run + "-waiting") }; k += 1; usleep(150_000) }
        say("back", ["run": run, "seconds": Date().timeIntervalSince(start), "got": got() - before])
        sleep(2); look(run + "-after", tree: got() == before)
    }

    func testPicking() {
        guard open() else { return }
        pick("automatic", count: want)
        pick("current", count: want, format: "Current")
        pick("remembered", count: want, show: true)
        safari.terminate(); sleep(1)
        if open() { pick("restarted", count: want, show: true) }
        pick("compatible", count: want, format: "Most Compatible")
        if open("&accept=image/heic") { pick("heic-only", count: 4) }
        if open("&accept=") { pick("anything", count: 4) }
        pick("back-to-automatic", count: want, format: "Automatic")
    }
}
