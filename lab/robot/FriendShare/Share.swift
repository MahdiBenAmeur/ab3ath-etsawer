import UIKit

/// Stands in for WhatsApp in the share sheet: takes 30 photos at most, like WhatsApp, opens every one and says how many arrived.
final class Share: UIViewController {
    let says = UILabel()
    var left: [NSItemProvider] = []
    var came = 0
    var opened = 0
    var bytes = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        says.font = .boldSystemFont(ofSize: 30)
        says.textColor = .black
        says.numberOfLines = 0
        says.textAlignment = .center
        says.text = "Wait"
        says.frame = view.bounds
        says.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(says)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        for item in extensionContext?.inputItems ?? [] {
            guard let one = item as? NSExtensionItem else { continue }
            left.append(contentsOf: one.attachments ?? [])
        }
        came = left.count
        takeOne()
    }

    func takeOne() {
        guard !left.isEmpty else {
            says.text = "\(came) photos arrived\n\(opened) open\n\(bytes / 1000) KB"
            DispatchQueue.main.asyncAfter(deadline: .now() + 9) { self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil) }
            return
        }
        let one = left.removeFirst()
        let kind = one.registeredTypeIdentifiers.first ?? "public.jpeg"
        _ = one.loadDataRepresentation(forTypeIdentifier: kind) { data, _ in
            let size = data?.count ?? 0
            let opens = data.flatMap { UIImage(data: $0) } != nil
            DispatchQueue.main.async {
                self.bytes += size
                if opens { self.opened += 1 }
                self.takeOne()
            }
        }
    }
}
