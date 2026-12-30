import SwiftUI
import SwiftMath

enum RichSpan: Equatable {
    case text(String)
    case math(String, display: Bool)
}

private let mathDelimiters: [(open: String, close: String, display: Bool)] = [
    ("$$", "$$", true),
    ("\\[", "\\]", true),
    ("\\(", "\\)", false),
    ("$", "$", false),
]

func parseRich(_ source: String) -> [RichSpan] {
    var spans: [RichSpan] = []
    var text = ""
    var rest = Substring(source)

    func flush() {
        if !text.isEmpty { spans.append(.text(text)); text = "" }
    }

    outer: while let first = rest.first {
        if first == "`", let end = rest.dropFirst().firstIndex(of: "`") {
            text.append(contentsOf: rest[...end])
            rest = rest[rest.index(after: end)...]
            continue
        }
        if rest.hasPrefix("\\$") {
            text.append("$")
            rest = rest.dropFirst(2)
            continue
        }
        for rule in mathDelimiters where rest.hasPrefix(rule.open) {
            let body = rest.dropFirst(rule.open.count)
            if let end = body.range(of: rule.close) {
                let math = String(body[body.startIndex..<end.lowerBound])
                if !rule.display && math.contains(where: \.isNewline) { continue }
                if rule.open == "$" {
                    // A price cannot open an equation that ends in the next price or inside code.
                    if math.first?.isWhitespace == true || math.last?.isWhitespace == true ||
                        math.contains("`") || body[end.upperBound...].first?.isNumber == true { continue }
                }
                if !math.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    flush()
                    spans.append(.math(math, display: rule.display))
                    rest = body[end.upperBound...]
                    continue outer
                }
            }
        }
        text.append(first)
        rest = rest.dropFirst()
    }
    flush()
    return spans
}

enum RichBlock: Equatable {
    case paragraph([RichSpan])
    case heading([RichSpan])
    case item(String, [RichSpan])
    case equation(String)
}

// Split only prose at newlines so display equations can span several lines.
func richBlocks(_ source: String) -> [RichBlock] {
    var blocks: [RichBlock] = []
    var line: [RichSpan] = []
    func finishLine() {
        guard !line.isEmpty else { return }
        defer { line.removeAll(keepingCapacity: true) }
        if line.count == 2, case .math(_, true) = line[0],
           case let .text(tail) = line[1], tail.allSatisfy({ $0.isWhitespace || $0.isPunctuation }) {
            line.removeLast()
        }
        if case let .math(tex, true) = line[0], line.count == 1 {
            blocks.append(.equation(tex.trimmingCharacters(in: .whitespacesAndNewlines)))
        } else if case let .text(start) = line[0],
                  let range = start.range(of: #"^\s*(#{1,6}|[-*•+]|\d+[.)])\s+"#, options: .regularExpression) {
            let marker = start[range].trimmingCharacters(in: .whitespaces)
            let rest = String(start[range.upperBound...])
            line.removeFirst()
            if !rest.isEmpty { line.insert(.text(rest), at: 0) }
            if marker.hasPrefix("#") { blocks.append(.heading(line)) }
            else { blocks.append(.item(marker.first?.isNumber == true ? marker : "•", line)) }
        } else {
            blocks.append(.paragraph(line))
        }
    }
    for span in parseRich(source) {
        guard case let .text(value) = span else { line.append(span); continue }
        let parts = value.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
        for (i, part) in parts.enumerated() {
            if i > 0 { finishLine() }
            let text = String(part)
            if !text.isEmpty && !(line.isEmpty && text.allSatisfy(\.isWhitespace)) {
                line.append(.text(text))
            }
        }
    }
    finishLine()
    return blocks
}

// Join a Korean particle to the preceding Latin word or formula without
// losing the inline markdown attributes at the boundary.
func richWords(_ source: String, afterFormula: Bool) -> AttributedString {
    let text = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
    var result = AttributedString()
    var start = text.startIndex
    var join = afterFormula
    for i in text.characters.indices {
        let c = text.characters[i]
        if join && ("가"..."힣").contains(c) {
            result += text[start..<i]
            result += AttributedString("\u{2060}", attributes: text.runs[i].attributes)
            start = i
        }
        join = c.isASCII && (c.isLetter || c.isNumber || "%)".contains(c))
    }
    result += text[start...]
    return result
}

private final class TypesetMath {
    let image: UIImage
    let descent: CGFloat
    private static let cache = NSCache<NSString, TypesetMath>()

    private init(image: UIImage, descent: CGFloat) {
        self.image = image.withRenderingMode(.alwaysTemplate)
        self.descent = descent
    }

    static func render(_ source: String, size: CGFloat, display: Bool) -> TypesetMath? {
        let key = "\(display):\(size):\(source)" as NSString
        if let existing = cache.object(forKey: key) { return existing }
        let aliases = [(#"\operatorname*"#, #"\mathrm"#), (#"\operatorname"#, #"\mathrm"#),
                       (#"\boldsymbol"#, #"\mathbf"#), (#"\bm"#, #"\mathbf"#),
                       (#"\lVert"#, #"\|"#), (#"\rVert"#, #"\|"#), (#"\lvert"#, "|"), (#"\rvert"#, "|"),
                       (#"\tfrac"#, #"\frac"#), (#"\dfrac"#, #"\frac"#), (#"\textbf"#, #"\mathbf"#), (#"\textit"#, #"\mathit"#)]
        let tex = aliases.reduce(source) { $0.replacingOccurrences(of: $1.0, with: $1.1) }
        var math = MathImage(latex: tex, fontSize: size, textColor: .black, labelMode: display ? .display : .text, textAlignment: .left)
        // Leave room for accents above the measured glyphs.
        let margin = ceil(size * 0.1)
        math.contentInsets = MTEdgeInsets(top: margin, left: 1, bottom: margin, right: 1)
        let (error, rendered, layout) = math.asImage()
        guard error == nil, let rendered else { return nil }
        let glyph = TypesetMath(image: rendered, descent: (layout?.descent ?? 0) + margin)
        cache.setObject(glyph, forKey: key)
        return glyph
    }
}

struct RichText: View {
    @Environment(\.appearanceTokens) private var theme
    let source: String
    var style: ThemeText = .body
    private var size: CGFloat { theme.value("text\(style.rawValue)Size") * theme.scale }

    var body: some View {
        VStack(alignment: .leading, spacing: theme.value("rowTextGap") + theme.lineSpacing(style)) {
            ForEach(Array(richBlocks(source).enumerated()), id: \.offset) { _, block in
                switch block {
                case let .paragraph(parts):
                    paragraph(parts)
                case let .heading(parts):
                    paragraph(parts).fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                case let .item(marker, parts):
                    HStack(alignment: .firstTextBaseline, spacing: theme.space(1.5)) {
                        Text(marker).themeText(style).foregroundStyle(Theme.secondary)
                        paragraph(parts)
                    }
                case let .equation(tex):
                    if let math = TypesetMath.render(tex, size: size, display: true) {
                        Image(uiImage: math.image).resizable().scaledToFit()
                            .frame(maxWidth: math.image.size.width)
                            .frame(maxWidth: .infinity)
                            .accessibilityLabel(tex)
                    } else {
                        Text(verbatim: tex).themeText(.meta, design: .monospaced)
                    }
                }
            }
        }
    }

    // The text engine needs one run of text to choose line breaks. Each
    // equation sits on the same baseline as the words on either side.
    private func paragraph(_ spans: [RichSpan]) -> some View {
        var line = Text(verbatim: "")
        var tallest: CGFloat = 0
        var afterFormula = false
        for span in spans {
            switch span {
            case let .text(words):
                let styled = richWords(words, afterFormula: afterFormula)
                line = Text("\(line)\(Text(styled))")
                afterFormula = false
            case let .math(tex, _):
                if let math = TypesetMath.render(tex, size: size, display: false) {
                    tallest = max(tallest, math.image.size.height)
                    let glyph = Text(Image(uiImage: math.image)).baselineOffset(-math.descent)
                    line = Text("\(line)\(glyph)")
                } else {
                    line = Text("\(line)\(Text(verbatim: tex).fontDesign(.monospaced))")
                }
                afterFormula = true
            }
        }
        return spaced(line, tallest: tallest).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func spaced(_ line: Text, tallest: CGFloat) -> some View {
        let height = size * 1.2
        // A tall fraction needs its natural height to clear the next line.
        if #available(iOS 26, *), tallest > 0, tallest <= height + theme.lineSpacing(style) {
            line.themeText(style).lineHeight(.exact(points: height))
        } else {
            line.themeText(style)
        }
    }
}
