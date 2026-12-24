import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ApplicationWindow {
    id: win
    title: appVersion ? 'KLC ' + appVersion : 'KLC'
    visible: false
    color: theme.bg

    property string server: ''
    property string appVersion: ''
    property var tr: ({})
    property var pluralCats: []
    property var uiLangs: []
    property string uiLang: 'en'
    property string uiChosen: ''
    property string uiSystem: 'en'
    property bool rtl: false
    property var packs: []
    property bool noLanguage: false
    property var update: null
    property bool canUpdate: false
    property int video: 0

    function t(key, args) {
        var s = tr[key]
        if (s === undefined) return key
        if (typeof s === 'object') {
            var n = args && args.n !== undefined ? args.n : 0
            var cat = pluralCats.length ? pluralCats[n < 200 ? n : 100 + n % 100] : 'other'
            s = s[cat] !== undefined ? s[cat] : s.other
        }
        if (args) for (var k in args) s = s.split('{' + k + '}').join(String(args[k]))
        return s
    }

    function uiName(code) {
        for (var i = 0; i < uiLangs.length; i++) if (uiLangs[i].code === code) return uiLangs[i].name
        return code
    }

    function themeName(key) {
        var own = tr['theme_' + key]
        return own !== undefined ? own : theme.names[key]
    }

    function packName(id) {
        for (var i = 0; i < packs.length; i++) if (packs[i].id === id) return packs[i].name
        return ''
    }

    function updateText() {
        if (!update) return ''
        if (update.status === 'downloading') return t('update_downloading', { n: update.progress })
        if (update.status === 'ready') return t('update_ready')
        if (update.status === 'failed') return t('update_failed', { error: update.error })
        return t('update_available', { latest: update.latest, current: update.current })
    }

    function takeUpdate(code, text) {
        if (code !== 200) return
        var v = null
        try { v = JSON.parse(text) } catch (e) { return }
        update = v
        if (v && v.status === 'ready') quit(0)
    }

    function installUpdate() {
        if (server === '') return
        request('POST', server + '/update', '', takeUpdate)
    }

    function applyPacks(data) {
        if (!data) return
        packs = data.packs ? data.packs : []
        langChosen = data.langChosen ? data.langChosen : ''
        langSystem = data.langSystem ? data.langSystem : ''
    }

    property var uiPending: null
    property var langPending: null
    property string updCheck: ''

    function setUiLang(code) {
        uiPending = code === uiChosen ? null : code
    }

    function applyLanguages() {
        var body = {}
        if (uiPending !== null) body.uiLang = uiPending
        if (langPending !== null) body.langs = langPending
        uiPending = null
        langPending = null
        if (server === '' || Object.keys(body).length === 0) return
        if (body.langs !== undefined) langChosen = body.langs
        saveUi()
        request('POST', server + '/languages', JSON.stringify(body), function () {})
    }

    function checkUpdates() {
        if (server === '' || updCheck === 'checking') return
        updCheck = 'checking'
        request('POST', server + '/update-check', '', function (code, text) {
            var v = null
            try { v = JSON.parse(text) } catch (e) {}
            if (code !== 200 || !v) {
                updCheck = 'failed'
                return
            }
            if (v.update) {
                updCheck = ''
                update = v.update
            } else {
                updCheck = v.error ? 'failed' : 'latest'
            }
        })
    }

    function applyI18n(data) {
        if (!data) return
        tr = data.strings ? data.strings : {}
        pluralCats = data.plural ? data.plural : []
        uiLangs = data.langs ? data.langs : []
        uiLang = data.lang ? data.lang : 'en'
        uiChosen = data.chosen ? data.chosen : ''
        uiSystem = data.system ? data.system : 'en'
        rtl = !!data.rtl
    }

    property bool inputMode: false
    property bool loading: true
    property real zoom: 1
    readonly property real base: Math.max(10, Qt.application.font.pointSize) * zoom
    readonly property real editorMin: bodyMetrics.lineSpacing * 3 + 36
    readonly property real availableHeight: Screen.desktopAvailableHeight - 40

    property var rowsData: []
    property var order: []
    property int rev: 0
    property string note: ''
    property real editorH: editorMin
    property int current: 0
    property string lastText: ''
    property bool replacedEdit: false
    property bool filling: false
    property bool choosing: false
    property bool busy: false
    property bool leaving: false
    property bool fitting: false
    property string checkedText: ''
    property var replaced: null
    property var ui: ({})
    property var langs: []
    property string lang: ''
    property string langChosen: ''
    property string langSystem: ''
    property var live: []
    property var segs: []
    property var entries: []
    property int markAt: -1
    property int hotMark: -1
    property int tipMark: -1
    property point tipPos: Qt.point(0, 0)
    property int flashMark: -1
    property string prevText: ''
    property bool longText: false
    property bool galleryOpen: false
    property bool sideShown: false
    property real addedW: 0
    property real preW: 0
    property bool expectLong: false
    property bool pressFocused: false
    readonly property real sideW: Math.round(Math.min(410, Math.max(330, base * 32 + 10)))
    readonly property string sideMode: galleryOpen ? 'gallery' : (longText && anyMarks ? 'changes' : '')
    readonly property bool modified: editor.text !== lastText
    readonly property int matchIndex: {
        rev
        var t = editor.text
        if (current >= 0 && current < rowsData.length && rowsData[current].text === t) return current
        for (var i = 0; i < rowsData.length; i++) if (rowsData[i].text === t) return i
        return -1
    }
    readonly property bool showVariants: rowsData.length > 1
    readonly property bool hasEditor: inputMode || rowsData.length > 0
    readonly property bool needsFix: inputMode && matchIndex < 0 && (editor.text.trim().length === 0 || editor.text !== checkedText)
    readonly property int rowCount: rowsData.length
    readonly property bool isOrig: { rev; return current >= 0 && current < rowsData.length && rowsData[current].id === 'orig' }
    readonly property var markKinds: {
        var k = { bad: false, fixed: false, pick: false, tap: false }
        var list = live
        for (var i = 0; i < list.length; i++) {
            var m = list[i]
            if (m.k === 'bad') k.bad = true
            else if (m.k === 'fixed') k.fixed = true
            else k.pick = true
            if (m.k !== 'bad') k.tap = true
        }
        return k
    }
    readonly property bool mac: Qt.platform.os === 'osx' || Qt.platform.os === 'macos'
    function keys(text) {
        return mac ? text.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥') : text
    }
    readonly property var keyHints: {
        var out
        if (loading) out = [['Esc', win.t('hint_close')]]
        else if (needsFix) out = [['Ctrl+Enter', win.t('hint_fix')], ['Esc', win.t('hint_close')]]
        else {
            out = editor.activeFocus ? [['Ctrl+Enter', win.t('hint_copy')]] : [['Enter', win.t('hint_copy')]]
            if (showVariants) out.push(editor.activeFocus ? ['Ctrl+1…9', win.t('hint_option')] : ['↑↓', win.t('hint_option')])
            out.push(['Esc', galleryOpen ? win.t('hint_close_settings') : win.t('hint_close')])
            if (!editor.activeFocus) out.push(['Tab', win.t('hint_edit')])
            if (live.length > 0) out.push(['Alt+↓', win.t('hint_next_mark')])
        }
        return out.map(function (h) { return [keys(h[0]), h[1]] })
    }
    readonly property bool chooserOpen: chooserLoader.item !== null && chooserLoader.item.visible
    readonly property bool anyMarks: {
        rev
        for (var i = 0; i < rowsData.length; i++) if (rowsData[i].marks && rowsData[i].marks.length > 0) return true
        return false
    }

    FontMetrics {
        id: bodyMetrics
        font.family: theme.textFont
        font.weight: theme.textWeight
        font.pointSize: theme.textSize
    }

    Instantiator {
        model: theme.wanted
        delegate: FontLoader {
            required property string modelData
            source: theme.fontDir + '/' + modelData
            onStatusChanged: if (status === FontLoader.Ready) theme.fontLoaded(modelData)
            Component.onCompleted: if (status === FontLoader.Ready) theme.fontLoaded(modelData)
        }
    }

    background: Rectangle {
        color: theme.bg
        Rectangle {
            anchors.fill: parent
            visible: theme.gradientBg
            gradient: Gradient {
                GradientStop { position: 0; color: theme.bg }
                GradientStop { position: 1; color: theme.bg2 }
            }
        }
        Loader {
            anchors.fill: parent
            active: theme.deco !== ''
            source: 'Deco.qml'
            onLoaded: item.kind = Qt.binding(function () { return theme.deco })
        }
        Rectangle {
            visible: theme.hasPanel
            anchors.fill: parent
            anchors.margins: 8
            color: theme.panel
            Bevel {}
        }
    }

    QtObject {
        id: theme
        property string mode: 'auto'
        property string preview: ''
        property string fontDir: ''
        property int version: 0
        readonly property string key: preview !== '' ? preview : mode
        readonly property var keys: ['auto', 'light', 'graphite', 'latte', 'dawn', 'mocha', 'nord', 'tokyo', 'rosepine', 'dracula', 'gruvbox', 'everforest', 'kanagawa', 'notebook', 'marshmallow', 'brutal', 'retro', 'neon']
        readonly property var groups: [['theme_group_main', 0, 3], ['theme_group_palettes', 3, 13], ['theme_group_bold', 13, 18]]
        readonly property var names: ({ auto: 'Системная', light: 'Светлая', graphite: 'Графит', latte: 'Catppuccin Latte', dawn: 'Rosé Pine Dawn', mocha: 'Catppuccin Mocha', nord: 'Nord', tokyo: 'Tokyo Night', rosepine: 'Rosé Pine', dracula: 'Dracula', gruvbox: 'Gruvbox', everforest: 'Everforest', kanagawa: 'Kanagawa', notebook: 'Тетрадь', marshmallow: 'Зефир', brutal: 'Брутализм', retro: 'Ретро', neon: 'Неон' })
        readonly property string modeName: names[mode] ? names[mode] : ''
        readonly property var st: win.styleOf(key)
        readonly property var familyFiles: ({
            'KLC Graphite': ['KLCGraphite-Medium.ttf', 'KLCGraphite-Bold.ttf'],
            'KLC Neon Text': ['KLCNeonText-Regular.ttf', 'KLCNeonText-SemiBold.ttf'],
            'KLC Neon Display': ['KLCNeonDisplay-Medium.ttf', 'KLCNeonDisplay-Bold.ttf'],
            'KLC Notebook Text': ['KLCNotebookText-Regular.ttf', 'KLCNotebookText-Bold.ttf'],
            'KLC Notebook Hand': ['KLCNotebookHand-Medium.ttf', 'KLCNotebookHand-Bold.ttf'],
            'KLC Brutal': ['KLCBrutal-Medium.ttf', 'KLCBrutal-ExtraBold.ttf'],
            'KLC Brutal Mono': ['KLCBrutalMono-Regular.ttf', 'KLCBrutalMono-SemiBold.ttf'],
            'KLC Marshmallow': ['KLCMarshmallow-Regular.ttf', 'KLCMarshmallow-SemiBold.ttf', 'KLCMarshmallow-ExtraBold.ttf'],
            'KLC Retro Pixel': ['KLCRetroPixel-Regular.ttf'],
            'KLC Retro Mono': ['KLCRetroMono-Regular.ttf']
        })
        property var wanted: []
        property var loadedFiles: ({})
        property int fontEpoch: 0
        readonly property string sysFont: Qt.application.font.family

        function filesOf(s) {
            var out = []
            if (!s) return out
            var fams = [s.uiFont, s.textFont, s.headFont, s.keyFont]
            for (var i = 0; i < fams.length; i++) {
                var list = familyFiles[fams[i]]
                if (list) for (var j = 0; j < list.length; j++) if (out.indexOf(list[j]) < 0) out.push(list[j])
            }
            return out
        }

        function want(files) {
            if (fontDir === '') return
            var add = []
            for (var i = 0; i < files.length; i++) if (wanted.indexOf(files[i]) < 0 && add.indexOf(files[i]) < 0) add.push(files[i])
            if (add.length > 0) wanted = wanted.concat(add)
        }

        function wantAll() {
            for (var i = 0; i < keys.length; i++) want(filesOf(win.styleOf(keys[i])))
        }

        function fontLoaded(file) {
            loadedFiles[file] = true
            fontEpoch++
        }

        function fam(f) {
            fontEpoch
            var list = familyFiles[f]
            if (!list) return f
            for (var i = 0; i < list.length; i++) if (!loadedFiles[list[i]]) return sysFont
            return f
        }

        onKeyChanged: want(filesOf(win.styleOf(key)))
        onFontDirChanged: want(filesOf(win.styleOf(key)))
        readonly property bool dark: st.dark
        readonly property color bg: st.bg
        readonly property color bg2: st.bg2 !== '' ? st.bg2 : st.bg
        readonly property bool gradientBg: st.bg2 !== ''
        readonly property bool glowSelected: st.glowSel === true
        readonly property color panel: st.panel !== '' ? st.panel : 'transparent'
        readonly property bool hasPanel: st.panel !== ''
        readonly property string deco: st.deco
        readonly property color ink: st.ink
        readonly property color muted: st.muted
        readonly property color faint: st.faint
        readonly property color surface: st.surface
        readonly property color head: st.head
        readonly property color head2: st.head2 !== '' ? st.head2 : st.head
        readonly property color headSelected: st.headSel
        readonly property color headSelected2: st.headSel2 !== '' ? st.headSel2 : st.headSel
        readonly property color headInk: st.headInk
        readonly property color headInkSelected: st.headInkSel
        readonly property color field: st.field
        readonly property color accent: st.accent
        readonly property color accent2: st.accent2 !== '' ? st.accent2 : st.accent
        readonly property bool accentGradient: st.accent2 !== ''
        readonly property color accentInk: st.accentInk
        readonly property color primary: st.primary !== '' ? st.primary : st.accent
        readonly property color primary2: st.primary2 !== '' ? st.primary2 : (st.accent2 !== '' ? st.accent2 : st.accent)
        readonly property color line: st.line
        readonly property color edge: st.edge
        readonly property color edgeSelected: st.edgeSel !== '' ? st.edgeSel : st.accent
        readonly property color hoverFill: st.hover
        readonly property color ring: mix(bg, ink, 0.5)
        readonly property color track: st.track
        readonly property color thumb: st.thumb
        readonly property color thumbHot: st.thumbHot
        readonly property color selFill: st.selFill !== '' ? st.selFill : st.accent
        readonly property color selInk: st.selInk !== '' ? st.selInk : st.accentInk
        readonly property color red: st.red
        readonly property color green: st.green
        readonly property color greenFill: st.greenFill
        readonly property color greenHot: st.greenHot
        readonly property color amber: st.amber
        readonly property color amberFill: st.amberFill
        readonly property color amberHot: st.amberHot
        readonly property color shadowColor: st.shadowColor
        readonly property color glow: st.glow !== '' ? st.glow : st.accent
        readonly property string markKind: st.mark
        readonly property string badKind: st.bad
        readonly property string headKind: st.headKind
        readonly property bool headDivider: st.headDivider
        readonly property int headDividerWidth: st.headDividerWidth
        readonly property string shadow: st.shadow
        readonly property real shadowX: st.shadowX
        readonly property real shadowY: st.shadowY
        readonly property string btnKind: st.btn
        readonly property string keyKind: st.keys
        readonly property string fieldDeco: st.fieldDeco
        readonly property real radius: st.radius
        readonly property real btnRadius: st.btnRadius
        readonly property real fieldRadius: st.fieldRadius
        readonly property real keyRadius: st.keyRadius
        readonly property int cardBorder: st.cardBorder
        readonly property int selBorder: st.selBorder
        readonly property string uiFont: fam(st.uiFont)
        readonly property string textFont: fam(st.textFont)
        readonly property string headFont: fam(st.headFont)
        readonly property string keyFont: fam(st.keyFont)
        readonly property int uiWeight: st.uiWeight
        readonly property int textWeight: st.textWeight
        readonly property int headWeight: st.headWeight
        readonly property int strongWeight: st.strongWeight
        readonly property real base: win.base
        readonly property real uiSize: base * st.uiScale
        readonly property real smallSize: base * st.uiScale * 0.92
        readonly property real textSize: base * st.textScale
        readonly property real headSize: base * st.headScale
        readonly property real keySize: base * st.keyScale
        readonly property real headSpacing: st.headSpacing
        readonly property real lineGap: st.lineGap
        readonly property string headCase: st.headCase
        readonly property color rowSel: st.rowSel !== '' ? st.rowSel : (st.headKind === 'bar' ? st.headSel : mix(surface, accent, dark ? 0.22 : 0.12))
        readonly property color rowSelInk: st.rowSelInk !== '' ? st.rowSelInk : st.ink
        readonly property color radioOn: st.radioOn !== '' ? st.radioOn : st.accent

        function caseOf(t) {
            return st.headCase === 'upper' ? t.toUpperCase() : t
        }

        function mix(a, b, t) {
            return Qt.rgba(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t, 1)
        }

        function setMode(key) {
            if (key === mode) return
            mode = key
            version++
        }

        function drawBad(ctx, x1, x2, y, h) {
            var floor = y + h - 3
            ctx.setLineDash([])
            ctx.strokeStyle = red
            ctx.lineJoin = 'round'
            ctx.lineCap = 'round'
            ctx.beginPath()
            ctx.moveTo(x1, floor)
            var x
            if (badKind === 'zigzag') {
                ctx.lineWidth = 2
                ctx.lineJoin = 'miter'
                var up = true
                for (x = x1 + 3; x < x2 + 3; x += 3) {
                    ctx.lineTo(Math.min(x, x2), floor + (up ? -1.5 : 1.5))
                    up = !up
                }
            } else if (badKind === 'pen') {
                ctx.lineWidth = 1.6
                var flip = 1
                for (x = x1; x < x2; x += 5) {
                    var nx = Math.min(x + 5, x2)
                    ctx.quadraticCurveTo((x + nx) / 2, floor + 2.6 * flip, nx, floor)
                    flip = -flip
                }
            } else {
                ctx.lineWidth = 1.4
                var low = true
                for (x = x1 + 2.5; x < x2 + 2.4; x += 2.5) {
                    ctx.lineTo(Math.min(x, x2), floor + (low ? 2.2 : 0))
                    low = !low
                }
            }
            ctx.stroke()
        }

        function underline(ctx, color, dash, x1, x2, yy, width) {
            ctx.strokeStyle = color
            ctx.lineWidth = width
            ctx.lineCap = dash.length ? 'butt' : 'round'
            ctx.setLineDash(dash)
            ctx.beginPath()
            ctx.moveTo(x1 - 0.5, yy)
            ctx.lineTo(x2 + 0.5, yy)
            ctx.stroke()
            ctx.setLineDash([])
        }

        function drawMark(ctx, kind, x1, x2, y, h, hot) {
            if (kind === 'bad') {
                drawBad(ctx, x1, x2, y, h)
                return
            }
            var fixed = kind === 'fixed'
            var color = fixed ? green : amber
            var fill = fixed ? (hot ? greenHot : greenFill) : (hot ? amberHot : amberFill)
            var dash = fixed ? [] : [3, 2.5]
            ctx.setLineDash([])
            ctx.fillStyle = fill
            if (markKind === 'marker') {
                ctx.fillRect(x1 - 2, y + h * 0.14, x2 - x1 + 4, h * 0.78)
                if (!fixed) underline(ctx, color, [4, 3], x1, x2, y + h - 2, 2)
                return
            }
            if (markKind === 'underline') {
                ctx.fillRect(x1 - 1, y + 1, x2 - x1 + 2, h - 2)
                underline(ctx, color, fixed ? [] : [4, 3], x1, x2, y + h - 1.5, 2)
                return
            }
            if (markKind === 'outline') {
                ctx.beginPath()
                ctx.roundedRect(x1 - 3, y + 1, x2 - x1 + 6, h - 2, 4, 4)
                ctx.fill()
                ctx.strokeStyle = color
                ctx.lineWidth = hot ? 2 : 1.3
                ctx.setLineDash(dash)
                ctx.stroke()
                ctx.setLineDash([])
                return
            }
            if (markKind === 'pen') {
                if (fixed) {
                    if (hot) {
                        ctx.beginPath()
                        ctx.ellipse(x1 - 6, y, x2 - x1 + 12, h)
                        ctx.fill()
                    }
                    ctx.strokeStyle = color
                    ctx.lineWidth = 1.6
                    ctx.beginPath()
                    ctx.ellipse(x1 - 6, y, x2 - x1 + 12, h)
                    ctx.stroke()
                } else {
                    ctx.fillRect(x1 - 2, y + h * 0.45, x2 - x1 + 4, h * 0.45)
                    underline(ctx, color, [3, 3], x1, x2, y + h - 2, 1.6)
                }
                return
            }
            ctx.beginPath()
            ctx.roundedRect(x1 - 2, y + 1, x2 - x1 + 4, h - 2, 4, 4)
            ctx.fill()
            underline(ctx, color, dash, x1, x2, y + h - 2, 2)
        }
    }

    QtObject {
        id: selection
        property var items: []
        property int rev: 0
        readonly property bool hasSelection: {
            rev
            for (var i = 0; i < items.length; i++) if (items[i].selectedText.length > 0) return true
            return false
        }

        function add(it) {
            items.push(it)
        }

        function remove(it) {
            var i = items.indexOf(it)
            if (i >= 0) items.splice(i, 1)
        }

        function ordered() {
            return items.filter(function (it) { return it.visible }).sort(function (a, b) { return a.order - b.order })
        }

        function locate(x, y) {
            var list = ordered()
            var best = null
            for (var i = 0; i < list.length; i++) {
                var it = list[i]
                var p = it.mapToItem(win.contentItem, 0, 0)
                var top = p.y
                var bottom = p.y + it.height
                var dy = y < top ? top - y : (y > bottom ? y - bottom : 0)
                var dx = x < p.x ? p.x - x : (x > p.x + it.width ? x - p.x - it.width : 0)
                var d = dy * 1000 + dx
                if (best === null || d <= best.d) best = { it: it, d: d, dy: dy, above: y < top, p: p }
            }
            if (best === null) return null
            var it2 = best.it
            var pos
            if (best.dy === 0) pos = it2.positionAt(Math.max(0, Math.min(x - best.p.x, it2.width)), Math.max(0, Math.min(y - best.p.y, it2.height)))
            else pos = best.above ? 0 : it2.length
            return { it: it2, pos: pos }
        }

        function clear() {
            for (var i = 0; i < items.length; i++) items[i].deselect()
            rev++
        }

        function begin(x, y) {
            clear()
            anchorAt = locate(x, y)
        }

        property var anchorAt: null

        function update(x, y) {
            var a = anchorAt
            var f = locate(x, y)
            if (a === null || f === null) return
            var list = ordered()
            var ia = list.indexOf(a.it)
            var ifc = list.indexOf(f.it)
            var lo = Math.min(ia, ifc)
            var hi = Math.max(ia, ifc)
            var first = ia <= ifc ? a : f
            var second = ia <= ifc ? f : a
            for (var i = 0; i < list.length; i++) {
                var it = list[i]
                if (i < lo || i > hi) it.deselect()
                else if (lo === hi) it.select(Math.min(a.pos, f.pos), Math.max(a.pos, f.pos))
                else if (i === lo) it.select(first.pos, it.length)
                else if (i === hi) it.select(0, second.pos)
                else it.selectAll()
            }
            rev++
        }

        function wordAt(x, y, whole) {
            clear()
            var at = locate(x, y)
            if (at === null) return
            if (whole) {
                var text = at.it.text
                var from = text.lastIndexOf('\n', at.pos - 1) + 1
                var to = text.indexOf('\n', at.pos)
                at.it.select(from, to < 0 ? text.length : to)
            } else {
                at.it.cursorPosition = at.pos
                at.it.selectWord()
            }
            rev++
        }

        function text() {
            var parts = []
            var list = ordered()
            for (var i = 0; i < list.length; i++) {
                var s = list[i].selectedText.split(String.fromCharCode(8233)).join('\n')
                if (s.length > 0) parts.push(s)
            }
            return parts.join('\n')
        }

        function copy() {
            copier.text = text()
            copier.selectAll()
            copier.copy()
        }
    }

    TextEdit {
        id: copier
        visible: false
    }

    component Key: Item {
        id: key
        property string cap: ''
        property string text: ''
        required property var th
        implicitWidth: row.implicitWidth
        implicitHeight: Math.max(capBox.height, hint.implicitHeight)
        Row {
            id: row
            spacing: 6
            anchors.verticalCenter: parent.verticalCenter
            Rectangle {
                id: capBox
                readonly property string kind: key.th.keyKind
                width: capText.implicitWidth + 12
                height: Math.round(key.th.base * 1.9)
                anchors.verticalCenter: parent.verticalCenter
                radius: kind === 'pill' ? height / 2 : key.th.keyRadius
                color: kind === 'ink' ? 'transparent' : kind === 'bevel' || kind === 'hard' ? key.th.surface : Qt.rgba(key.th.ink.r, key.th.ink.g, key.th.ink.b, key.th.dark ? 0.08 : 0.05)
                border.width: kind === 'bevel' ? 0 : kind === 'hard' ? 2 : 1
                border.color: kind === 'neon' ? key.th.edge : kind === 'hard' ? key.th.shadowColor : kind === 'ink' ? key.th.accent : key.th.line
                Rectangle {
                    visible: capBox.kind === 'soft' || capBox.kind === 'pill'
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    anchors.leftMargin: parent.radius / 2
                    anchors.rightMargin: parent.radius / 2
                    height: 2
                    color: key.th.line
                }
                Rectangle {
                    visible: capBox.kind === 'hard'
                    x: 2
                    y: 2
                    z: -1
                    width: parent.width
                    height: parent.height
                    color: key.th.shadowColor
                }
                Bevel { visible: capBox.kind === 'bevel'; deep: false }
                Text {
                    id: capText
                    anchors.centerIn: parent
                    text: key.cap
                    color: capBox.kind === 'ink' || capBox.kind === 'neon' ? key.th.accent : key.th.ink
                    font.family: key.th.keyFont
                    font.pointSize: key.th.keySize
                    font.weight: key.th.strongWeight
                }
            }
            Text {
                id: hint
                anchors.verticalCenter: parent.verticalCenter
                text: key.text
                color: key.th.muted
                font.family: key.th.uiFont
                font.pointSize: key.th.smallSize
                font.weight: key.th.uiWeight
            }
        }
    }

    component Swatch: Canvas {
        id: sw
        property string kind: 'fixed'
        required property var th
        width: kind === 'bad' ? 30 : 26
        height: 18
        onPaint: {
            var c = getContext('2d')
            c.clearRect(0, 0, width, height)
            th.drawMark(c, kind, 3, width - 3, -2, height, false)
        }
        Component.onCompleted: requestPaint()
        onKindChanged: requestPaint()
        Connections { target: sw.th; function onKeyChanged() { sw.requestPaint() } }
    }

    component SelText: TextEdit {
        id: st
        required property var sel
        property int order: 0
        readOnly: true
        selectByMouse: false
        activeFocusOnPress: false
        persistentSelection: true
        selectionColor: theme.selFill
        selectedTextColor: theme.selInk
        wrapMode: TextEdit.Wrap
        textFormat: TextEdit.PlainText
        Component.onCompleted: sel.add(st)
        Component.onDestruction: sel.remove(st)
        HoverHandler { cursorShape: Qt.IBeamCursor }
    }

    width: Math.max(560, Math.min(win.ui.width > 0 ? win.ui.width : 920, Screen.desktopAvailableWidth - 40))
    height: Math.max(minimumHeight, Math.min(main.implicitHeight + 48, Screen.desktopAvailableHeight - 80))
    minimumWidth: sideShown ? 560 + sideW : 560
    minimumHeight: 360

    property bool wasActive: false
    onActiveChanged: {
        if (active) wasActive = true
        else if (wasActive && !inputMode) win.quit(0)
    }

    function styleOf(k) {
        var p = win.palette
        var sys = Qt.application.font.family
        var mix = theme.mix
        var s = {
            dark: false, bg: '#e9ebee', bg2: '', panel: '', deco: '',
            ink: '#1a1c20', muted: '#5d6066', faint: '#8a8d93',
            surface: '#f6f7f9', head: '#e6e7ea', head2: '', headSel: '#ccd9f6', headSel2: '', headInk: '#1a1c20', headInkSel: '#1a1c20',
            field: '#ffffff', line: '#c0c2c5', edge: '#a3a5a8', edgeSel: '',
            accent: '#2563eb', accent2: '', accentInk: '#ffffff', primary: '', primary2: '', hover: '#141a1c20',
            track: '#dcdee2', thumb: '#93969b', thumbHot: '#6b6e74', selFill: '', selInk: '',
            red: '#d92d2d', green: '#2da44e', greenFill: '#382da44e', greenHot: '#662da44e',
            amber: '#b7791f', amberFill: '#47f2b21a', amberHot: '#80f2b21a',
            shadowColor: '#000000', glow: '', shadow: 'none', shadowX: 0, shadowY: 0,
            mark: 'pill', bad: 'wave', headKind: 'bar', headDivider: true, headDividerWidth: 1,
            btn: 'soft', keys: 'soft', fieldDeco: '',
            radius: 12, btnRadius: 9, fieldRadius: 12, keyRadius: 5, cardBorder: 1, selBorder: 2,
            uiFont: sys, textFont: sys, headFont: sys, keyFont: sys,
            uiWeight: Font.Medium, textWeight: Font.Normal, headWeight: Font.DemiBold, strongWeight: Font.DemiBold,
            uiScale: 1, textScale: 1.25, headScale: 1, keyScale: 0.88, headSpacing: 0, lineGap: 0,
            headCase: '', glowSel: false, rowSel: '', rowSelInk: '', radioOn: ''
        }
        var darkMarks = { red: '#ff6b6b', green: '#5fe08a', greenFill: '#2b5fe08a', greenHot: '#4d5fe08a', amber: '#f5c042', amberFill: '#2bf5c042', amberHot: '#4df5c042' }
        var put = function (o) { for (var name in o) s[name] = o[name] }
        var col = function (x) { return typeof x === 'string' ? Qt.darker(x, 1) : x }
        var fade = function (x, a) { var c = col(x); return Qt.rgba(c.r, c.g, c.b, a) }
        var pal = function (o) {
            var dk = o.dark === true
            var card = col(o.card)
            var acc = col(o.accent)
            var tx = col(o.text)
            var fld = col(o.field ? o.field : o.card)
            put({
                dark: dk, bg: o.bg, bg2: '', deco: '',
                ink: o.text, muted: o.sub, faint: o.faint,
                surface: o.card, head: o.card, headSel: mix(card, acc, dk ? 0.24 : 0.16), headInk: o.text, headInkSel: o.text,
                field: fld, line: o.line, edge: o.edge, edgeSel: o.accent,
                accent: o.accent, accentInk: o.accentInk, hover: Qt.rgba(tx.r, tx.g, tx.b, dk ? 0.07 : 0.05),
                track: mix(card, tx, dk ? 0.1 : 0.08), thumb: mix(card, tx, dk ? 0.32 : 0.3), thumbHot: o.accent,
                selFill: o.sel ? o.sel : mix(fld, acc, dk ? 0.36 : 0.26), selInk: o.text,
                red: o.red, green: o.green, greenFill: fade(o.green, dk ? 0.2 : 0.18), greenHot: fade(o.green, dk ? 0.38 : 0.34),
                amber: o.amber, amberFill: fade(o.amber, dk ? 0.3 : 0.28), amberHot: fade(o.amber, dk ? 0.5 : 0.48),
                shadow: 'soft', shadowColor: dk ? '#000000' : (o.shade ? o.shade : '#1a1c20'),
                headKind: 'plain', headDivider: false, selBorder: 1,
                rowSel: o.rowSel ? o.rowSel : mix(card, acc, dk ? 0.2 : 0.13), rowSelInk: o.text, radioOn: o.accent
            })
        }
        if (k === 'auto') {
            var b = p.window
            var t = p.windowText
            var dk = b.hslLightness < 0.5
            var sf = mix(b, p.base, 0.5)
            put({
                dark: dk, bg: b, ink: t, surface: sf, field: mix(b, p.base, 0.8), accent: p.highlight,
                accentInk: p.highlight.hslLightness > 0.62 ? '#14161a' : '#ffffff',
                head: mix(sf, t, dk ? 0.09 : 0.07), headSel: mix(sf, p.highlight, dk ? 0.32 : 0.2), headInk: t, headInkSel: t,
                line: mix(b, t, dk ? 0.26 : 0.2), edge: mix(b, t, dk ? 0.4 : 0.34), muted: mix(t, b, 0.36), faint: mix(t, b, 0.52),
                hover: Qt.rgba(t.r, t.g, t.b, dk ? 0.1 : 0.07), track: mix(b, t, dk ? 0.12 : 0.09), thumb: mix(b, t, dk ? 0.56 : 0.42), thumbHot: mix(b, t, dk ? 0.68 : 0.62)
            })
            if (dk) put(darkMarks)
        } else if (k === 'graphite') {
            pal({ dark: true, bg: '#232427', card: '#2c2d31', field: '#27282b', line: '#3b3d42', edge: '#45474d',
                  text: '#eeeff2', sub: '#b3b6bd', faint: '#8a8d95', accent: '#eeeff2', accentInk: '#1d1e21',
                  green: '#7ddba7', amber: '#f2c86d', red: '#ff8c8c', rowSel: '#3e4046', sel: '#475166' })
            put({ uiFont: 'KLC Graphite', headFont: 'KLC Graphite', keyFont: 'KLC Graphite',
                  uiWeight: Font.Medium, headWeight: Font.Bold, strongWeight: Font.Bold, radius: 14, btnRadius: 10, fieldRadius: 14, keyRadius: 6 })
        } else if (k === 'latte') {
            pal({ bg: '#e6e9ef', card: '#eff1f5', field: '#f5f6f9', line: '#ccd0da', edge: '#bcc0cc',
                  text: '#4c4f69', sub: '#5c5f77', faint: '#7c7f93', accent: '#8839ef', accentInk: '#ffffff',
                  green: '#40a02b', amber: '#c4780f', red: '#d20f39', shade: '#4c4f69' })
            put({ radius: 14, btnRadius: 10, fieldRadius: 14 })
        } else if (k === 'dawn') {
            pal({ bg: '#faf4ed', card: '#fffaf3', field: '#fffcf8', line: '#dfdad9', edge: '#cecacd',
                  text: '#575279', sub: '#6e6a8a', faint: '#8f8aa0', accent: '#286983', accentInk: '#fffaf3',
                  green: '#3d8a95', amber: '#c27a1e', red: '#b4637a', rowSel: '#f4e6de', shade: '#575279' })
            put({ radioOn: '#d7827e', radius: 16, btnRadius: 12, fieldRadius: 16, keyRadius: 6 })
        } else if (k === 'mocha') {
            pal({ dark: true, bg: '#181825', card: '#1e1e2e', line: '#313244', edge: '#45475a',
                  text: '#cdd6f4', sub: '#a6adc8', faint: '#7f849c', accent: '#cba6f7', accentInk: '#11111b',
                  green: '#a6e3a1', amber: '#f9e2af', red: '#f38ba8', sel: '#45475a' })
            put({ radius: 14, btnRadius: 10, fieldRadius: 14 })
        } else if (k === 'nord') {
            pal({ dark: true, bg: '#2e3440', card: '#3b4252', field: '#373e4c', line: '#434c5e', edge: '#4c566a',
                  text: '#eceff4', sub: '#c2c9d6', faint: '#98a1b3', accent: '#88c0d0', accentInk: '#2e3440',
                  green: '#a3be8c', amber: '#ebcb8b', red: '#d57780', sel: '#4c566a' })
            put({ radius: 10, btnRadius: 8, fieldRadius: 10, keyRadius: 4 })
        } else if (k === 'tokyo') {
            pal({ dark: true, bg: '#16161e', card: '#1a1b26', line: '#292e42', edge: '#3b4261',
                  text: '#c0caf5', sub: '#9aa5ce', faint: '#737aa2', accent: '#7aa2f7', accentInk: '#16161e',
                  green: '#9ece6a', amber: '#e0af68', red: '#f7768e', rowSel: '#283457', sel: '#33467c' })
        } else if (k === 'rosepine') {
            pal({ dark: true, bg: '#191724', card: '#1f1d2e', line: '#2e2b42', edge: '#403d52',
                  text: '#e0def4', sub: '#a7a3c2', faint: '#7f7b98', accent: '#ebbcba', accentInk: '#191724',
                  green: '#9ccfd8', amber: '#f6c177', red: '#eb6f92', rowSel: '#3a3242', sel: '#403d52' })
            put({ radius: 16, btnRadius: 12, fieldRadius: 16, keyRadius: 6 })
        } else if (k === 'dracula') {
            pal({ dark: true, bg: '#21222c', card: '#282a36', line: '#383a4a', edge: '#44475a',
                  text: '#f8f8f2', sub: '#b9bdd4', faint: '#8790b8', accent: '#bd93f9', accentInk: '#21222c',
                  green: '#50fa7b', amber: '#ffb86c', red: '#ff5555', rowSel: '#3a3c4e', sel: '#44475a' })
            put({ radius: 10, btnRadius: 8, fieldRadius: 10 })
        } else if (k === 'gruvbox') {
            pal({ dark: true, bg: '#1d2021', card: '#282828', line: '#3c3836', edge: '#504945',
                  text: '#ebdbb2', sub: '#bdae93', faint: '#928374', accent: '#fe8019', accentInk: '#1d2021',
                  green: '#b8bb26', amber: '#fabd2f', red: '#fb4934', rowSel: '#3c3836', sel: '#504945' })
            put({ radius: 6, btnRadius: 4, fieldRadius: 6, keyRadius: 3 })
        } else if (k === 'everforest') {
            pal({ dark: true, bg: '#232a2e', card: '#2d353b', line: '#3a4449', edge: '#475258',
                  text: '#d3c6aa', sub: '#a7b2a8', faint: '#859289', accent: '#a7c080', accentInk: '#232a2e',
                  green: '#83c092', amber: '#dbbc7f', red: '#e67e80', sel: '#475258' })
            put({ radius: 14, btnRadius: 10, fieldRadius: 14 })
        } else if (k === 'kanagawa') {
            pal({ dark: true, bg: '#16161d', card: '#1f1f28', line: '#2a2a37', edge: '#363646',
                  text: '#dcd7ba', sub: '#a9a68f', faint: '#7f7e74', accent: '#7e9cd8', accentInk: '#16161d',
                  green: '#98bb6c', amber: '#e6c384', red: '#e46876', rowSel: '#223249', sel: '#2d4f67' })
            put({ radius: 8, btnRadius: 6, fieldRadius: 8, keyRadius: 4 })
        } else if (k === 'neon') {
            put({
                dark: true, bg: '#0b0619', bg2: '#230b3f', deco: 'synth',
                ink: '#f7efff', muted: '#bea9e0', faint: '#8670ad',
                surface: '#e0130a2b', head: '#00000000', headSel: '#00000000', headInk: '#c58cff', headInkSel: '#ff5ad9',
                field: '#ee0d0621', line: '#4dff5ad9', edge: '#80a463ff', edgeSel: '#ff5ad9',
                accent: '#ff3fd2', accent2: '#7b5cff', accentInk: '#ffffff', primary: '#d4149f', primary2: '#6a45f0', hover: '#29ff3fd2',
                track: '#2a1647', thumb: '#7b4fc7', thumbHot: '#ff5ad9', selFill: '#ff3fd2', selInk: '#ffffff',
                red: '#ff5c93', green: '#5ef2ff', greenFill: '#245ef2ff', greenHot: '#475ef2ff', amber: '#ffe45c', amberFill: '#24ffe45c', amberHot: '#47ffe45c',
                shadow: 'glow', glow: '#ff3fd2', shadowColor: '#a463ff',
                mark: 'outline', headKind: 'plain', headDivider: false, selBorder: 2, cardBorder: 1,
                radius: 10, btnRadius: 10, fieldRadius: 10, keyRadius: 5, btn: 'neon', keys: 'neon',
                uiFont: 'KLC Neon Text', textFont: 'KLC Neon Text', headFont: 'KLC Neon Display', keyFont: 'KLC Neon Display',
                uiWeight: Font.Normal, textWeight: Font.Normal, headWeight: Font.Bold, strongWeight: Font.DemiBold,
                keyScale: 0.72, textScale: 1.24, rowSel: '#3b1452', rowSelInk: '#ffffff', radioOn: '#ff5ad9'
            })
        } else if (k === 'notebook') {
            put({
                bg: '#fbfbf6', deco: 'grid',
                ink: '#1d2433', muted: '#56607a', faint: '#8b93a7',
                surface: '#e8ffffff', head: '#00000000', headSel: '#00000000', headInk: '#2446c4', headInkSel: '#1636b0',
                field: '#ffffff', line: '#c6d4ea', edge: '#bccbe2', edgeSel: '#2446c4',
                accent: '#2446c4', accentInk: '#ffffff', hover: '#142446c4',
                track: '#e3e9f3', thumb: '#a9b7d0', thumbHot: '#2446c4',
                red: '#d42828', green: '#169846', greenFill: '#1a169846', greenHot: '#33169846', amber: '#d97f00', amberFill: '#4dffcf5c', amberHot: '#80ffcf5c',
                shadow: 'paper', shadowColor: '#2446c4',
                mark: 'pen', bad: 'pen', headKind: 'hand', headDivider: false, selBorder: 2,
                radius: 3, btnRadius: 18, fieldRadius: 3, keyRadius: 4, btn: 'ink', keys: 'ink', fieldDeco: 'lines',
                uiFont: 'KLC Notebook Text', textFont: 'KLC Notebook Text', headFont: 'KLC Notebook Hand', keyFont: 'KLC Notebook Hand',
                uiWeight: Font.Normal, textWeight: Font.Normal, headWeight: Font.Bold, strongWeight: Font.Bold,
                headScale: 1.5, keyScale: 1.2, textScale: 1.27, rowSel: '#e1e8fb', rowSelInk: '#1d2433', radioOn: '#2446c4'
            })
        } else if (k === 'brutal') {
            put({
                bg: '#e3e2dc', deco: 'dots',
                ink: '#0b0b0b', muted: '#2f2f2f', faint: '#5e5e5e',
                surface: '#ffffff', head: '#ffffff', headSel: '#ffe500', headInk: '#0b0b0b', headInkSel: '#0b0b0b',
                field: '#ffffff', line: '#0b0b0b', edge: '#0b0b0b', edgeSel: '#0b0b0b',
                accent: '#2b3cff', accentInk: '#ffffff', hover: '#ffe500',
                track: '#ffffff', thumb: '#0b0b0b', thumbHot: '#2b3cff', selFill: '#2b3cff', selInk: '#ffffff',
                red: '#ff1f1f', green: '#0b0b0b', greenFill: '#b3ff3a', greenHot: '#9ef00a', amber: '#0b0b0b', amberFill: '#ffe500', amberHot: '#ffd000',
                shadow: 'hard', shadowColor: '#0b0b0b', shadowX: 6, shadowY: 6,
                mark: 'marker', bad: 'zigzag', headKind: 'bar', headDivider: true, headDividerWidth: 3, cardBorder: 3, selBorder: 3,
                radius: 0, btnRadius: 0, fieldRadius: 0, keyRadius: 0, btn: 'hard', keys: 'hard',
                uiFont: 'KLC Brutal', headFont: 'KLC Brutal', keyFont: 'KLC Brutal Mono',
                uiWeight: Font.Medium, textWeight: Font.Normal, headWeight: Font.ExtraBold, strongWeight: Font.ExtraBold,
                headScale: 1.1, headSpacing: -0.2, rowSel: '#ffe500', rowSelInk: '#0b0b0b', radioOn: '#0b0b0b'
            })
        } else if (k === 'marshmallow') {
            put({
                bg: '#efe9ff', bg2: '#ffecf2', deco: 'blobs',
                ink: '#2f2547', muted: '#655b82', faint: '#958db0',
                surface: '#ffffff', head: '#ffffff', headSel: '#ffffff', headInk: '#9a86d6', headInkSel: '#6d4dff',
                field: '#ffffff', line: '#ebe4fb', edge: '#00ffffff', edgeSel: '#8c70ff',
                accent: '#7b5cff', accent2: '#ff7eb0', accentInk: '#ffffff', primary: '#6a45f0', primary2: '#c8336e', hover: '#147b5cff',
                track: '#ece6ff', thumb: '#c9bcff', thumbHot: '#7b5cff',
                red: '#ff4f86', green: '#16a56f', greenFill: '#3325d48c', greenHot: '#5525d48c', amber: '#ef8a1f', amberFill: '#40ffb46b', amberHot: '#66ffb46b',
                shadow: 'soft', shadowColor: '#6a4dff',
                headKind: 'plain', headDivider: false, cardBorder: 0, selBorder: 2,
                radius: 26, btnRadius: 999, fieldRadius: 24, keyRadius: 10, btn: 'pill', keys: 'pill',
                uiFont: 'KLC Marshmallow', textFont: 'KLC Marshmallow', headFont: 'KLC Marshmallow', keyFont: 'KLC Marshmallow',
                uiWeight: Font.DemiBold, textWeight: Font.Normal, headWeight: Font.ExtraBold, strongWeight: Font.ExtraBold,
                textScale: 1.22, rowSel: '#efe9ff', rowSelInk: '#2f2547', radioOn: '#7b5cff'
            })
        } else if (k === 'retro') {
            put({
                bg: '#008080', panel: '#c0c0c0',
                ink: '#000000', muted: '#2b2b2b', faint: '#555555',
                surface: '#c0c0c0', head: '#808080', head2: '#b8b8b8', headSel: '#000080', headSel2: '#1084d0', headInk: '#d4d0c8', headInkSel: '#ffffff',
                field: '#ffffff', line: '#808080', edge: '#808080', edgeSel: '#000000',
                accent: '#000080', accentInk: '#ffffff', hover: '#00000000',
                track: '#dfdfdf', thumb: '#c0c0c0', thumbHot: '#c0c0c0', selFill: '#000080', selInk: '#ffffff',
                red: '#ff0000', green: '#007a00', greenFill: '#9cf09c', greenHot: '#6fe06f', amber: '#7a6a00', amberFill: '#ffff8a', amberHot: '#ffee44',
                shadow: 'bevel', mark: 'marker', headKind: 'title', headDivider: false, cardBorder: 0, selBorder: 0,
                radius: 0, btnRadius: 0, fieldRadius: 0, keyRadius: 0, btn: 'bevel', keys: 'bevel', fieldDeco: 'sunken',
                uiFont: 'KLC Retro Mono', headFont: 'KLC Retro Pixel', keyFont: 'KLC Retro Pixel',
                uiWeight: Font.Normal, textWeight: Font.Normal, headWeight: Font.Normal, strongWeight: Font.Normal,
                headScale: 0.72, keyScale: 0.62, rowSel: '#000080', rowSelInk: '#ffffff', radioOn: '#000000'
            })
        }
        return s
    }


    function rowStat(i) {
        rev
        var r = rowsData[i]
        if (!r || !r.marks || r.marks.length === 0) return ''
        var bad = 0
        var fixed = 0
        var picks = 0
        for (var j = 0; j < r.marks.length; j++) {
            var k = r.marks[j].k
            if (k === 'bad') bad++
            else if (k === 'fixed') fixed++
            else picks++
        }
        var parts = []
        if (bad) parts.push(win.t('stat_errors', { n: bad }))
        if (fixed) parts.push(win.t('stat_fixes', { n: fixed }))
        if (picks) parts.push(win.t('stat_unclear', { n: picks }))
        return parts.join(', ')
    }

    function preview(i) {
        rev
        var r = rowsData[i]
        if (!r) return ''
        var t = r.text.length > 300 ? r.text.slice(0, 300) : r.text
        return t.replace(/\s*\n\s*/g, ' / ')
    }

    function fill(text, cursorAtEnd) {
        filling = true
        editor.text = text
        editor.cursorPosition = cursorAtEnd ? editor.length : 0
        filling = false
        prevText = editor.text
    }

    function copyMarks(list) {
        var out = []
        for (var i = 0; i < list.length; i++) {
            var c = {}
            for (var key in list[i]) c[key] = list[i][key]
            c.mi = i
            out.push(c)
        }
        return out
    }

    function clone(m) {
        var c = {}
        for (var key in m) c[key] = m[key]
        return c
    }

    function setLive(list) {
        live = list
        markAt = -1
        hotMark = -1
        tipMark = -1
        flashMark = -1
        layoutLater.restart()
    }

    function isPunct(mk) {
        return mk.k === 'fixed' && !mk.orig && /^(?:[,;:]| [—–-])$/.test(editor.text.slice(mk.s, mk.e))
    }

    function tappable(m) {
        var mk = live[m]
        if (!mk || mk.k === 'bad') return false
        return (mk.alts && mk.alts.length > 1) || isPunct(mk)
    }

    function relayoutMarks() {
        var out = []
        var t = editor.text
        var len = t.length
        var list = live
        for (var m = 0; m < list.length; m++) {
            var mk = list[m]
            if (mk.e > len || mk.s >= mk.e) continue
            var cur = null
            var r0 = editor.positionToRectangle(mk.s)
            for (var p = mk.s; p < mk.e; p++) {
                var r1 = editor.positionToRectangle(p + 1)
                if (p === mk.s && t.charAt(p) === ' ') {
                    r0 = r1
                    continue
                }
                var same = Math.abs(r1.y - r0.y) < 2 && r1.x > r0.x
                var x2 = same ? r1.x : r0.x + bodyMetrics.advanceWidth(t.charAt(p))
                if (cur && Math.abs(cur.y - r0.y) < 2) cur.x2 = x2
                else {
                    cur = { m: m, k: mk.k, x1: r0.x, x2: x2, y: r0.y, h: r0.height }
                    if (mk.capOnly && mk.k === 'pick' && p === mk.s) {
                        cur.k = 'cap'
                        cur.cx = x2
                    } else if (mk.cap && mk.k !== 'bad' && p === mk.s) {
                        cur.cx = x2
                    }
                    out.push(cur)
                }
                r0 = r1
            }
        }
        segs = out
        buildEntries()
        markCanvas.requestPaint()
        ticks.requestPaint()
    }

    function wordBefore(t, at) {
        var e = at
        var s = e
        while (s > 0 && /[0-9A-Za-z\u00c0-\u024f\u0300-\u036f\u0370-\u03ff\u0400-\u052f\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u0e00-\u0eff\u1000-\u109f\u10a0-\u10ff\u1780-\u17ff\u1e00-\u1eff\u200c'’-]/.test(t.charAt(s - 1))) s--
        return t.slice(s, e)
    }

    function otherAlt(alts, now) {
        for (var i = 0; alts && i < alts.length; i++) if (alts[i].toLowerCase() !== now.toLowerCase()) return alts[i]
        return ''
    }

    function buildEntries() {
        var t = editor.text
        var out = []
        var line = 1
        var pos = 0
        var list = live
        for (var i = 0; i < list.length; i++) {
            var mk = list[i]
            var to = Math.min(mk.s, t.length)
            for (; pos < to; pos++) if (t.charCodeAt(pos) === 10) line++
            var now = t.slice(mk.s, mk.e)
            var e = { k: mk.k, line: line, a: now, b: '', q: false, why: mk.why ? mk.why : '' }
            if (mk.k === 'bad') {
                e.b = mk.to !== undefined ? mk.to : ''
            } else if (mk.capOnly) {
                if (now !== mk.from) {
                    e.a = mk.from
                    e.b = now
                } else {
                    e.k = 'pick'
                    e.b = now.charAt(0).toUpperCase() + now.slice(1)
                    e.q = true
                }
            } else if (mk.k === 'pick') {
                e.b = otherAlt(mk.alts, now)
                e.q = e.b !== ''
                if (now.toLowerCase() !== String(mk.from).toLowerCase()) e.a = mk.from
            } else if (!mk.orig) {
                var w = wordBefore(t, mk.s)
                e.a = w
                e.b = w + now
            } else {
                e.a = mk.orig
                e.b = now
            }
            out.push(e)
        }
        entries = out
    }

    function segAt(x, y) {
        var list = segs
        for (var i = 0; i < list.length; i++) {
            var s = list[i]
            if (x >= s.x1 - 2 && x <= s.x2 + 2 && y >= s.y && y <= s.y + s.h) return s.m
        }
        return -1
    }

    function segOf(m) {
        var list = segs
        for (var i = 0; i < list.length; i++) if (list[i].m === m) return list[i]
        return null
    }

    function hoverAt(x, y) {
        var m = segAt(x, y)
        if (m !== tipMark) {
            tipMark = m
            var s = m >= 0 ? segOf(m) : null
            if (s) tipPos = Qt.point(s.x1, s.y + s.h + 4)
        }
        hotMark = m >= 0 && tappable(m) ? m : -1
    }

    function tipFor(m) {
        var mk = live[m]
        if (!mk) return ''
        if (mk.k === 'bad') return mk.to ? win.t('tip_bad_to', { to: mk.to }) : win.t('tip_bad')
        if (mk.capOnly) return mk.why ? mk.why : win.t('why_sentence_start')
        if (isPunct(mk)) return win.t('tip_punct', { why: mk.why ? mk.why : win.t('tip_punct_default') })
        if (mk.k === 'pick') return mk.why ? win.t('tip_pick_why', { why: mk.why }) : win.t('tip_pick')
        if (mk.orig) return mk.why ? win.t('tip_was_why', { orig: mk.orig, why: mk.why }) : win.t('tip_was', { orig: mk.orig })
        return mk.why ? mk.why : ''
    }

    function trackEdit() {
        var now = editor.text
        var old = prevText
        prevText = now
        if (filling || choosing || old === now || live.length === 0) return
        var n = Math.min(old.length, now.length)
        var a = 0
        while (a < n && old.charCodeAt(a) === now.charCodeAt(a)) a++
        var b = 0
        while (b < n - a && old.charCodeAt(old.length - 1 - b) === now.charCodeAt(now.length - 1 - b)) b++
        var end = old.length - b
        var d = now.length - old.length
        var out = []
        var list = live
        for (var i = 0; i < list.length; i++) {
            var mk = list[i]
            if (mk.e <= a) out.push(mk)
            else if (mk.s >= end) {
                var c = clone(mk)
                c.s += d
                c.e += d
                out.push(c)
            }
        }
        var at = markAt
        live = out
        markAt = Math.min(at, out.length - 1)
        hotMark = -1
        tipMark = -1
        layoutLater.restart()
    }

    function kindAfter(mk, alt) {
        if (mk.k === 'bad') return 'bad'
        if (mk.from === undefined || mk.from === '') return 'fixed'
        if (mk.capOnly) return alt === mk.from ? 'pick' : 'fixed'
        return alt.toLowerCase() === String(mk.from).toLowerCase() ? 'pick' : 'fixed'
    }

    function choose(m, alt) {
        var lm = live[m]
        if (!lm) return
        var old = editor.text.slice(lm.s, lm.e)
        if (alt === old) return
        var d = alt.length - old.length
        var row = current < rowsData.length ? rowsData[current] : null
        var mk = row && lm.mi !== undefined && lm.mi >= 0 && row.marks ? row.marks[lm.mi] : null
        if (mk && row.text.slice(mk.s, mk.e) === old) {
            var end = mk.e
            row.text = row.text.slice(0, mk.s) + alt + row.text.slice(mk.e)
            mk.e = mk.s + alt.length
            mk.k = kindAfter(mk, alt)
            for (var k = 0; k < row.marks.length; k++) {
                if (k !== lm.mi && row.marks[k].s >= end) {
                    row.marks[k].s += d
                    row.marks[k].e += d
                }
            }
        }
        var clean = !modified
        choosing = true
        editor.remove(lm.s, lm.e)
        if (alt.length > 0) editor.insert(lm.s, alt)
        choosing = false
        prevText = editor.text
        var out = []
        var list = live
        for (var i = 0; i < list.length; i++) {
            var x = list[i]
            if (i === m) {
                if (alt.length === 0) continue
                var c = clone(x)
                c.e = x.s + alt.length
                c.k = kindAfter(x, alt)
                out.push(c)
            } else if (x.s >= lm.e) {
                var c2 = clone(x)
                c2.s += d
                c2.e += d
                out.push(c2)
            } else out.push(x)
        }
        if (clean) lastText = editor.text
        live = out
        if (markAt >= out.length) markAt = out.length - 1
        rev++
        layoutLater.restart()
    }

    function show(i, keepView) {
        var flick = editorScroll.contentItem
        var y = flick.contentY
        var pos = editor.cursorPosition
        fill(rowsData[i].text, false)
        lastText = editor.text
        setLive(copyMarks(rowsData[i].marks || []))
        if (!keepView) return
        editor.cursorPosition = Math.min(pos, editor.length)
        Qt.callLater(function () { flick.contentY = Math.max(0, Math.min(y, flick.contentHeight - flick.height)) })
    }

    function use(i) {
        if (i < 0 || i >= rowCount) return
        if (i === current && !modified) return
        var before = modified ? { text: editor.text, base: lastText, index: current, live: live } : null
        current = i
        show(i, true)
        replaced = before
        replacedEdit = before !== null
    }

    function step(d) {
        var k = order.indexOf(current)
        if (k < 0) return
        var n = k + d
        if (n >= 0 && n < order.length) use(order[n])
    }

    function useNth(n) {
        if (n >= 0 && n < order.length) use(order[n])
    }

    function undoReplace() {
        if (!replaced) return
        var before = replaced
        current = before.index
        fill(before.text, true)
        lastText = before.base
        replaced = null
        replacedEdit = false
        setLive(before.live ? before.live : [])
    }

    function ascii(value) {
        var json = JSON.stringify(value)
        var out = ''
        for (var i = 0; i < json.length; i++) {
            var code = json.charCodeAt(i)
            out += code > 126 ? '\\u' + ('0000' + code.toString(16)).slice(-4) : json.charAt(i)
        }
        return out
    }

    function learned() {
        var out = []
        if (current < 0 || current >= rowCount) return out
        var row = rowsData[current]
        for (var i = 0; i < row.marks.length; i++) {
            var mk = row.marks[i]
            if (!mk.alts || mk.alts.length < 2 || !mk.def || !mk.from) continue
            var now = row.text.slice(mk.s, mk.e)
            if (now.toLowerCase() === mk.def.toLowerCase()) continue
            out.push({ from: mk.from, to: now })
        }
        return out
    }

    function edited(text) {
        if (current < 0 || current >= rowCount || rowsData[current].text === text) return null
        var row = rowsData[current]
        var fixes = []
        var picks = []
        for (var i = 0; i < row.marks.length; i++) {
            var mk = row.marks[i]
            if (mk.k === 'fixed' && mk.orig) fixes.push({ s: mk.s, e: mk.e, orig: mk.orig })
            else if (mk.k === 'pick' && !mk.capOnly && mk.alts && mk.alts.length > 1) picks.push({ s: mk.s, e: mk.e, from: mk.from, alts: mk.alts })
        }
        return { base: row.text, fixes: fixes, picks: picks }
    }

    function uiState() {
        return { theme: theme.mode, width: Math.round(Math.max(560, win.width - (sideShown ? addedW : 0) - preW)), scale: zoom }
    }

    function setZoom(z) {
        var v = Math.round(Math.max(0.8, Math.min(1.25, z)) * 20) / 20
        if (Math.abs(v - zoom) < 0.001) return
        zoom = v
        saveUi()
        if (!galleryOpen) refitLater.restart()
    }

    function refit() {
        fitEditor()
        fitting = true
        fitTimer.restart()
        Qt.callLater(function () { win.steerOn(); win.height = Math.max(win.minimumHeight, Math.min(main.implicitHeight + 48, Screen.desktopAvailableHeight - 80)) })
    }

    function logUi() {
        console.log('KLC-UI ' + JSON.stringify(uiState()))
    }

    function saveUi() {
        if (server !== '') request('POST', server + '/ui', JSON.stringify(uiState()), function () {})
    }

    function switchLangs(id) {
        langPending = id === langChosen ? null : id
    }

    function leave(code, report) {
        if (leaving) return
        leaving = true
        var data = report ? report : {}
        data.ui = uiState()
        logUi()
        visible = false
        leaveTimer.code = code
        leaveTimer.start()
        if (server === '') {
            Qt.exit(code)
            return
        }
        request('POST', server + '/done', JSON.stringify(data), function () { Qt.exit(code) })
    }

    onWidthChanged: {
        videoPlace()
        keepCenter()
    }
    onHeightChanged: {
        videoPlace()
        keepCenter()
    }

    property bool steer: false
    property real seenW: 0
    property real seenH: 0

    Timer {
        id: steerOff
        interval: 400
        onTriggered: win.steer = false
    }

    function steerOn() {
        steer = true
        steerOff.restart()
    }

    function clampX(v) {
        return Math.max(Screen.virtualX, Math.min(v, Screen.virtualX + Screen.width - width))
    }

    function clampY(v) {
        return Math.max(Screen.virtualY, Math.min(v, Screen.virtualY + Screen.height - height))
    }

    function centerOnScreen() {
        x = clampX(Screen.virtualX + Math.round((Screen.width - width) / 2))
        y = clampY(Screen.virtualY + Math.round((Screen.height - height) / 2))
        seenW = width
        seenH = height
    }

    function keepCenter() {
        if (video > 0 || !visible || seenW <= 0) return
        if (steer) {
            x = clampX(x - Math.round((width - seenW) / 2))
            y = clampY(y - Math.round((height - seenH) / 2))
        }
        seenW = width
        seenH = height
    }

    function videoPlace() {
        if (video <= 0) return
        x = Math.round((Screen.width - width) / 2)
        y = Math.max(8, Math.round((Screen.height - video - height) / 2))
    }

    function videoMap(item, out) {
        if (item.objectName && item.visible) {
            var p = item.mapToItem(null, 0, 0)
            out[item.objectName] = [Math.round(p.x), Math.round(p.y), Math.round(item.width), Math.round(item.height)]
        }
        for (var i = 0; i < item.children.length; i++) videoMap(item.children[i], out)
        return out
    }

    Timer {
        running: win.video > 0
        repeat: true
        interval: 200
        onTriggered: {
            var out = win.videoMap(win.contentItem, { window: [0, 0, win.width, win.height] })
            if (chooserLoader.item && chooserLoader.item.opened) {
                win.videoMap(chooserLoader.item.contentItem, out)
                out.alts = chooserLoader.item.alts
            }
            out.marks = win.segs.map(function (s) {
                var p = editor.mapToItem(null, s.x1, s.y)
                var mk = win.live[s.m]
                return [Math.round(p.x), Math.round(p.y), Math.round(s.x2 - s.x1), Math.round(s.h), s.m, mk ? editor.text.slice(mk.s, mk.e) : '', s.k]
            })
            console.log('KLC-VIDEO ' + JSON.stringify(out))
        }
    }

    Timer {
        id: leaveTimer
        property int code: 0
        interval: 1500
        onTriggered: Qt.exit(code)
    }

    function quit(code) {
        leave(code, null)
    }

    function copyResult() {
        var text = editor.text
        if (text.length === 0) { win.quit(0); return }
        if (leaving) return
        var picks = learned()
        if (picks.length > 0) console.log('KLC-LEARN ' + ascii(picks))
        var edit = edited(text)
        if (edit) console.log('KLC-EDIT ' + ascii(edit))
        console.log('KLC-RESULT ' + ascii(text))
        leave(10, { result: text, learn: picks, edit: edit ? edit : null })
    }

    function fitEditor() {
        var extra = 6 + (theme.shadow === 'hard' ? theme.shadowY + 2 : 0)
        var cap = Math.max(editorMin, Screen.desktopAvailableHeight - 80 - 48 - (main.implicitHeight - editorH) - extra)
        editorH = Math.max(editorMin, Math.min(cap, editor.implicitHeight) + extra)
    }

    function growEditor() {
        if (loading || galleryOpen || editorH >= editor.implicitHeight + 6) return
        var before = editorH
        fitEditor()
        if (editorH > before) Qt.callLater(fitHeight)
    }

    function fitHeight() {
        steerOn()
        height = Math.max(height, Math.min(main.implicitHeight + 48, Screen.desktopAvailableHeight - 80))
    }

    function fitSide() {
        steerOn()
        var want = sideMode !== ''
        if (want && !sideShown) {
            sideShown = true
            if (preW > 0) {
                addedW = preW
                preW = 0
                return
            }
            var w = win.width
            win.width = Math.min(Screen.desktopAvailableWidth - 40, w + sideW)
            addedW = Math.max(0, win.width - w)
        } else if (!want && sideShown) {
            sideShown = false
            win.width = Math.max(560, win.width - addedW)
            addedW = 0
        } else if (!want && preW > 0) {
            win.width = Math.max(560, win.width - preW)
            preW = 0
        }
    }

    onSideModeChanged: Qt.callLater(fitSide)

    function arrange(view) {
        rowsData = view.rows
        var o = []
        if (view.rows.length > 0) {
            o.push(0)
            if (view.first !== 0) o.push(view.first)
            for (var i = 1; i < view.rows.length; i++) if (i !== view.first) o.push(i)
        }
        order = o
        rev++
        note = view.note
        replaced = null
        replacedEdit = false
        selection.clear()
        var t = view.rows.length > 0 ? view.rows[view.first].text : ''
        longText = t.length > 600 || t.split('\n').length > 6
    }

    function load(view) {
        var mine = editor.text
        arrange(view)
        checkedText = mine
        if (view.rows.length <= 1 && !(view.rows.length === 1 && view.rows[0].marks.length > 0)) {
            rowsData = []
            order = []
            rev++
            current = 0
            lastText = mine
            longText = false
            setLive([])
            return
        }
        current = view.first
        if (view.rows[view.first].text !== mine) {
            show(view.first, false)
            replaced = { text: mine, base: mine, index: 0, live: [] }
            replacedEdit = true
        } else {
            lastText = mine
            setLive(copyMarks(view.rows[view.first].marks || []))
        }
        checkedText = editor.text
        Qt.callLater(fitEditor)
        fitting = true
        fitTimer.restart()
        Qt.callLater(fitHeight)
    }

    Timer {
        id: layoutLater
        interval: 0
        onTriggered: win.relayoutMarks()
    }

    Timer {
        readonly property bool busy: win.update !== null && (win.update.status === 'downloading' || win.update.status === 'ready')
        interval: busy ? 500 : 4000
        repeat: true
        running: win.server !== '' && win.canUpdate && (busy || win.update === null)
        onTriggered: win.request('GET', win.server + '/update', null, win.takeUpdate)
    }

    Timer {
        id: flashTimer
        interval: 1400
        onTriggered: win.flashMark = -1
    }

    Timer {
        id: chooserLater
        interval: 190
        property int mark: -1
        onTriggered: if (mark >= 0 && mark < win.live.length) win.openChooser(mark, keyHandler)
    }

    Timer {
        id: fitTimer
        interval: 600
        onTriggered: win.fitting = false
    }

    Timer {
        id: refitLater
        interval: 80
        onTriggered: win.refit()
    }

    onHotMarkChanged: markCanvas.requestPaint()
    onFlashMarkChanged: markCanvas.requestPaint()

    Connections {
        target: editor
        function onImplicitHeightChanged() { win.growEditor() }
    }

    Connections {
        target: main
        function onImplicitHeightChanged() {
            if (!win.fitting) return
            win.steerOn()
            win.height = Math.max(win.minimumHeight, Math.min(main.implicitHeight + 48, Screen.desktopAvailableHeight - 80))
        }
    }

    function submit() {
        var text = editor.text
        if (busy || text.trim().length === 0) return
        busy = true
        request('POST', server + '/fix', text, function (status, body) {
            busy = false
            if (status === 200) load(JSON.parse(body))
            else note = win.t('note_calc_failed')
        })
    }

    function openGallery() {
        if (galleryOpen) {
            closeGallery(true)
            return
        }
        if (chooserLoader.item) chooserLoader.item.close()
        theme.wantAll()
        fitting = false
        fitTimer.stop()
        steerOn()
        win.height = Math.max(win.height, Math.min(Screen.desktopAvailableHeight - 80, 900))
        galleryOpen = true
    }

    function closeGallery(apply) {
        if (apply) applyLanguages()
        uiPending = null
        langPending = null
        if (updCheck !== 'checking') updCheck = ''
        theme.preview = ''
        galleryOpen = false
        keyHandler.forceActiveFocus()
        refitLater.restart()
    }

    function revealMark(i) {
        var mk = live[i]
        if (!mk) return
        var r = editor.positionToRectangle(mk.s)
        var flick = editorScroll.contentItem
        var limit = Math.max(0, flick.contentHeight - flick.height)
        var top = flick.contentY
        if (r.y >= top + 6 && r.y + r.height <= top + flick.height - 6) return false
        editorWheelAnim.stop()
        editorWheelAnim.from = flick.contentY
        editorWheelAnim.to = Math.max(0, Math.min(limit, r.y - flick.height * 0.35))
        editorWheelAnim.start()
        return true
    }

    function goToMark(i) {
        if (i < 0 || i >= live.length) return
        if (chooserLoader.item) chooserLoader.item.close()
        markAt = i
        flashMark = i
        flashTimer.restart()
        var moved = revealMark(i)
        if (!tappable(i)) return
        chooserLater.mark = i
        chooserLater.interval = moved ? 190 : 10
        chooserLater.restart()
    }

    function stepMark(d) {
        if (live.length === 0) return
        var i = markAt < 0 ? (d > 0 ? 0 : live.length - 1) : Math.max(0, Math.min(live.length - 1, markAt + d))
        goToMark(i)
    }

    function openChooser(m, back) {
        var mk = live[m]
        var s = segOf(m)
        if (!mk || !s) return
        chooserLoader.active = true
        var chooser = chooserLoader.item
        var now = editor.text.slice(mk.s, mk.e)
        var punct = isPunct(mk)
        chooser.markIndex = m
        chooser.alts = punct ? [now, ''] : mk.alts
        chooser.names = punct ? [win.t('chooser_keep', { text: now.trim() }), win.t('chooser_remove')] : []
        chooser.nowText = now
        chooser.orig = punct ? '' : (mk.orig ? mk.orig : '')
        chooser.why = mk.why ? mk.why : ''
        chooser.cap = !!mk.cap && !mk.capOnly
        var caps = 0
        var low = false
        if (mk.capOnly) {
            for (var c = 0; c < live.length; c++) {
                if (!live[c].capOnly) continue
                var cw = editor.text.slice(live[c].s, live[c].e)
                caps++
                if (cw.charAt(0) !== cw.charAt(0).toUpperCase()) low = true
            }
        }
        chooser.capsAll = caps
        chooser.capsUp = low
        chooser.back = back ? back : win.activeFocusItem
        chooser.hi = Math.max(0, chooser.alts.indexOf(now))
        markAt = m
        chooserAt = { m: m, h: s.h }
        chooser.open()
        placeChooser()
    }

    property var chooserAt: null

    function placeChooser() {
        var chooser = chooserLoader.item
        if (!chooser || !chooser.visible || !chooserAt) return
        var s = segOf(chooserAt.m)
        if (!s) return
        var pos = editor.mapToItem(Overlay.overlay, s.x1, s.y + s.h + 4)
        var area = mainArea.mapToItem(Overlay.overlay, 0, 0)
        chooser.x = Math.max(area.x + 8, Math.min(pos.x, area.x + mainArea.width - chooser.width - 8))
        chooser.y = pos.y + chooser.height > win.height - 8 ? Math.max(8, pos.y - chooser.height - s.h - 12) : pos.y
    }

    function chooseAllCaps(up) {
        for (var i = 0; i < live.length; i++) {
            if (!live[i].capOnly) continue
            var w = editor.text.slice(live[i].s, live[i].e)
            var t = (up ? w.charAt(0).toUpperCase() : w.charAt(0).toLowerCase()) + w.slice(1)
            if (t !== w) choose(i, t)
        }
    }

    function request(method, url, body, done) {
        var xhr = new XMLHttpRequest()
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== XMLHttpRequest.DONE) return
            done(xhr.status, xhr.responseText)
        }
        xhr.open(method, url)
        if (body !== null) xhr.setRequestHeader('Content-Type', 'text/plain; charset=utf-8')
        xhr.send(body)
    }

    function appear() {
        if (visible) return
        if (video <= 0) centerOnScreen()
        visible = true
        raise()
        requestActivate()
        enterAnim.restart()
        enterDone.restart()
        win.height = win.height
        fitting = true
        fitTimer.restart()
        Qt.callLater(fitEditor)
    }

    Timer {
        id: enterDone
        interval: 450
        onTriggered: {
            enterAnim.stop()
            frame.opacity = 1
            rise.y = 0
        }
    }

    ParallelAnimation {
        id: enterAnim
        NumberAnimation { target: frame; property: 'opacity'; from: 0.35; to: 1; duration: 150; easing.type: Easing.OutCubic }
        NumberAnimation { target: rise; property: 'y'; from: 8; to: 0; duration: 200; easing.type: Easing.OutCubic }
    }

    function start(view) {
        loading = false
        lateShow.stop()
        inputMode = view.server !== ''
        arrange(view)
        current = view.first
        Qt.callLater(fitSide)
        if (visible) {
            fitting = true
            fitTimer.restart()
            Qt.callLater(function () { win.steerOn(); win.height = Math.max(win.minimumHeight, Math.min(main.implicitHeight + 48, Screen.desktopAvailableHeight - 80)) })
        }
        if (inputMode) {
            fill(view.input, true)
            lastText = editor.text
            checkedText = ''
            setLive([])
            appear()
            editor.forceActiveFocus()
            Qt.callLater(fitEditor)
            return
        }
        if (rowsData.length > 0) show(view.first, false)
        else {
            fill('', false)
            setLive([])
        }
        lastText = editor.text
        Qt.callLater(fitEditor)
        appear()
        keyHandler.forceActiveFocus()
        noLanguage = !!view.noLanguage
        if (noLanguage && !galleryOpen) Qt.callLater(openGallery)
    }

    function begin() {
        var args = Qt.application.arguments
        var file = args.length > 0 ? args[args.length - 1] : ''
        request('GET', file, null, function (status, text) {
            var session = null
            try { session = JSON.parse(text) } catch (e) { session = null }
            if (!session || !session.url) {
                console.log('KLC-ERROR session')
                Qt.exit(1)
                return
            }
            server = session.url
            appVersion = session.version ? session.version : ''
            applyI18n(session.i18n)
            applyPacks(session)
            update = session.update ? session.update : null
            canUpdate = !!session.canUpdate
            video = Number(session.video) || 0
            videoPlace()
            ui = session.ui ? session.ui : {}
            langs = session.langs ? session.langs : []
            lang = session.lang ? session.lang : ''
            theme.fontDir = session.fonts ? session.fonts : ''
            expectLong = !!session.size && (session.size.chars > 600 || session.size.lines > 6)
            if (theme.keys.indexOf(ui.theme) >= 0) theme.mode = ui.theme
            if (ui.scale >= 0.8 && ui.scale <= 1.25) zoom = ui.scale
            request('GET', server + '/view', null, function (status, text) {
                if (status !== 200) {
                    console.log('KLC-ERROR view ' + status)
                    Qt.exit(1)
                    return
                }
                start(JSON.parse(text))
            })
        })
    }

    Timer {
        id: lateShow
        interval: 450
        running: true
        onTriggered: {
            if (!win.loading) return
            win.note = win.t('note_checking')
            if (win.expectLong) {
                var w = win.width
                win.width = Math.min(Screen.desktopAvailableWidth - 40, w + win.sideW)
                win.preW = Math.max(0, win.width - w)
                win.height = Math.min(Screen.desktopAvailableHeight - 80, bodyMetrics.lineSpacing * 26 + 330)
            }
            win.appear()
        }
    }

    Component.onCompleted: {
        Qt.application.domain = 'klc'
        editorScroll.contentItem.boundsBehavior = Flickable.StopAtBounds
        editorScroll.contentItem.interactive = false
        begin()
    }

    onClosing: function (close) {
        if (leaving) return
        close.accepted = false
        leave(0, null)
    }

    Shortcut { sequence: 'Escape'; enabled: !win.chooserOpen; onActivated: win.galleryOpen ? win.closeGallery() : win.quit(0) }
    Shortcut { sequence: 'Ctrl+Return'; enabled: !win.loading; onActivated: win.needsFix ? win.submit() : win.copyResult() }
    Shortcut { sequence: 'Ctrl+Enter'; enabled: !win.loading; onActivated: win.needsFix ? win.submit() : win.copyResult() }
    Shortcut { sequence: 'Return'; enabled: !win.loading && !editor.activeFocus && !win.chooserOpen && !win.galleryOpen; onActivated: win.copyResult() }
    Shortcut { sequence: 'Enter'; enabled: !win.loading && !editor.activeFocus && !win.chooserOpen && !win.galleryOpen; onActivated: win.copyResult() }
    Shortcut { sequence: 'Ctrl+Z'; enabled: win.replacedEdit; onActivated: win.undoReplace() }
    Shortcut { sequence: 'Ctrl+C'; enabled: selection.hasSelection && !editor.activeFocus; onActivated: selection.copy() }
    Shortcut { sequence: 'Up'; enabled: !editor.activeFocus && !win.chooserOpen && !win.galleryOpen; onActivated: win.step(-1) }
    Shortcut { sequence: 'Down'; enabled: !editor.activeFocus && !win.chooserOpen && !win.galleryOpen; onActivated: win.step(1) }
    Shortcut { sequence: 'Alt+Down'; enabled: win.live.length > 0; onActivated: win.stepMark(1) }
    Shortcut { sequences: ['Ctrl++', 'Ctrl+=']; onActivated: win.setZoom(win.zoom + 0.05) }
    Shortcut { sequence: 'Ctrl+-'; onActivated: win.setZoom(win.zoom - 0.05) }
    Shortcut { sequence: 'Ctrl+0'; onActivated: win.setZoom(1) }
    Shortcut { sequence: 'Alt+Up'; enabled: win.live.length > 0; onActivated: win.stepMark(-1) }
    Instantiator {
        model: 9
        delegate: Shortcut {
            sequence: 'Ctrl+' + (index + 1)
            enabled: !win.chooserOpen && win.showVariants
            onActivated: win.useNth(index)
        }
    }

    Item {
        id: keyHandler
        Keys.onPressed: function (event) {
            var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
            if (event.key === Qt.Key_Escape) {
                if (win.galleryOpen) win.closeGallery()
                else win.quit(0)
            } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                win.copyResult()
            } else if (event.key === Qt.Key_Up) {
                win.step(-1)
            } else if (event.key === Qt.Key_Down) {
                win.step(1)
            } else if (ctrl && event.key === Qt.Key_Z && win.replacedEdit) {
                win.undoReplace()
            } else {
                return
            }
            event.accepted = true
        }
    }

    Loader {
        id: chooserLoader
        active: false
        source: 'Chooser.qml'
        onLoaded: {
            item.widthChanged.connect(win.placeChooser)
            item.heightChanged.connect(win.placeChooser)
        }
    }

    Connections {
        target: chooserLoader.item
        function onOpened() { win.placeChooser() }
    }

    Item {
        id: frame
        anchors.fill: parent
        LayoutMirroring.enabled: win.rtl
        LayoutMirroring.childrenInherit: true

        Item {
            id: mainArea
            x: win.rtl && win.sideShown ? win.sideW : 0
            width: parent.width - (win.sideShown ? win.sideW : 0)
            height: parent.height

            ColumnLayout {
                id: main
                anchors.fill: parent
                anchors.leftMargin: theme.hasPanel ? 22 : 24
                anchors.rightMargin: win.sideShown ? 10 : (theme.hasPanel ? 22 : 24)
                anchors.topMargin: theme.hasPanel ? 20 : 22
                anchors.bottomMargin: theme.hasPanel ? 20 : 22
                spacing: 14
                transform: Translate { id: rise; y: 0 }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 12

                    Item {
                        Layout.fillWidth: true
                        implicitHeight: win.note !== '' ? noteText.implicitHeight : 0
                        SelText {
                            id: noteText
                            width: parent.width
                            sel: selection
                            order: 10
                            visible: win.note !== ''
                            color: theme.muted
                            font.family: theme.uiFont
                            font.weight: theme.uiWeight
                            font.pointSize: theme.uiSize
                            text: win.note
                        }
                    }
                    Item {
                        visible: win.loading
                        Layout.preferredWidth: 120
                        Layout.preferredHeight: 4
                        clip: true
                        Rectangle { anchors.fill: parent; radius: height / 2; color: theme.track }
                        Rectangle {
                            id: sweep
                            width: parent.width * 0.35
                            height: parent.height
                            radius: height / 2
                            color: theme.accent
                            NumberAnimation on x {
                                running: win.loading && win.visible
                                loops: Animation.Infinite
                                from: -sweep.width
                                to: 120
                                duration: 900
                                easing.type: Easing.InOutQuad
                            }
                        }
                    }
                    Btn {
                        id: themeBtn
                        objectName: 'settings'
                        th: theme
                        compact: true
                        label: win.t('btn_settings') + (win.galleryOpen ? (win.rtl ? ' ◂' : ' ▸') : '')
                        spoken: win.t('btn_settings')
                        onClicked: win.openGallery()
                    }
                }

                Item {
                    id: variants
                    Layout.fillWidth: true
                    visible: win.showVariants
                    readonly property real pad: theme.shadow === 'bevel' ? 4 : Math.max(4, Math.min(8, theme.radius * 0.4))
                    implicitHeight: listBox.height + (theme.shadow === 'hard' ? theme.shadowY : 0)

                    Rectangle {
                        visible: theme.shadow === 'hard'
                        x: theme.shadowX
                        y: theme.shadowY
                        width: listBox.width
                        height: listBox.height
                        color: theme.shadowColor
                    }
                    SoftShadow {
                        dark: theme.dark
                        visible: theme.shadow === 'soft' || theme.shadow === 'paper'
                        anchors.fill: listBox
                        color: theme.shadowColor
                        r: listBox.radius
                        depth: theme.shadow === 'paper' ? 0.5 : 0.9
                    }
                    Glow {
                        visible: theme.shadow === 'glow'
                        anchors.fill: listBox
                        color: theme.shadowColor
                        r: listBox.radius
                        spread: 8
                        strength: 0.45
                    }
                    Rectangle {
                        id: listBox
                        width: parent.width - (theme.shadow === 'hard' ? theme.shadowX : 0)
                        height: rowsCol.implicitHeight + 2 * variants.pad
                        radius: theme.radius
                        color: theme.shadow === 'bevel' ? theme.field : theme.surface
                        border.width: theme.shadow === 'bevel' ? 0 : theme.cardBorder
                        border.color: theme.edge
                        Bevel { visible: theme.shadow === 'bevel'; sunken: true }

                        Column {
                            id: rowsCol
                            x: variants.pad
                            y: variants.pad
                            width: parent.width - 2 * variants.pad
                            spacing: 2

                            Repeater {
                                model: win.order
                                delegate: Rectangle {
                                    id: vrow
                                    required property int modelData
                                    required property int index
                                    readonly property bool on: modelData === win.current
                                    readonly property var row: { win.rev; return win.rowsData[modelData] }
                                    readonly property color inkNow: on ? theme.rowSelInk : theme.ink
                                    width: rowsCol.width
                                    height: Math.round(Math.max(theme.base * 2.9, vlabel.implicitHeight + 14))
                                    radius: Math.max(0, Math.min(theme.radius, 14) - variants.pad + 2)
                                    color: on ? theme.rowSel : (vhover.hovered ? theme.hoverFill : 'transparent')
                                    Accessible.role: Accessible.RadioButton
                                    Accessible.name: vlabel.text + ', ' + win.preview(modelData)
                                    Accessible.description: vstat.text
                                    Accessible.checkable: true
                                    Accessible.checked: on
                                    Accessible.onPressAction: win.use(modelData)

                                    Item {
                                        id: radio
                                        anchors.left: parent.left
                                        anchors.leftMargin: 10
                                        width: Math.round(theme.base * 1.3)
                                        height: width
                                        anchors.verticalCenter: parent.verticalCenter
                                        Rectangle {
                                            anchors.fill: parent
                                            radius: theme.radius < 4 ? 0 : width / 2
                                            color: theme.shadow === 'bevel' ? '#ffffff' : 'transparent'
                                            border.width: theme.btnKind === 'hard' ? 2 : 1.5
                                            border.color: vrow.on ? theme.radioOn : theme.ring
                                            Rectangle {
                                                anchors.centerIn: parent
                                                width: Math.round(parent.width * 0.46)
                                                height: width
                                                radius: parent.radius > 0 ? width / 2 : 0
                                                color: theme.shadow === 'bevel' ? '#000000' : theme.radioOn
                                                visible: vrow.on
                                            }
                                        }
                                    }
                                    Text {
                                        id: vlabel
                                        anchors.left: radio.right
                                        anchors.leftMargin: 10
                                        width: Math.min(implicitWidth, parent.width * 0.5)
                                        anchors.verticalCenter: parent.verticalCenter
                                        elide: Text.ElideRight
                                        text: vrow.row ? theme.caseOf(vrow.row.label) : ''
                                        color: vrow.inkNow
                                        font.family: theme.headKind === 'hand' ? theme.headFont : theme.uiFont
                                        font.pointSize: theme.headKind === 'hand' ? theme.headSize * 0.82 : theme.uiSize
                                        font.weight: vrow.on ? theme.strongWeight : theme.uiWeight
                                        font.letterSpacing: theme.headCase === 'upper' ? 0.6 : 0
                                    }
                                    Text {
                                        id: vstat
                                        anchors.right: parent.right
                                        anchors.rightMargin: 12
                                        anchors.verticalCenter: parent.verticalCenter
                                        text: win.rowStat(vrow.modelData)
                                        color: vrow.on ? vrow.inkNow : theme.muted
                                        opacity: vrow.on ? 0.8 : 1
                                        font.family: theme.uiFont
                                        font.pointSize: theme.smallSize
                                    }
                                    Text {
                                        anchors.left: vlabel.right
                                        anchors.leftMargin: 14
                                        anchors.right: vstat.left
                                        anchors.rightMargin: 14
                                        anchors.verticalCenter: parent.verticalCenter
                                        elide: Text.ElideRight
                                        maximumLineCount: 1
                                        text: win.preview(vrow.modelData)
                                        color: vrow.on ? vrow.inkNow : theme.muted
                                        opacity: vrow.on ? 0.78 : 1
                                        font.family: theme.textFont
                                        font.weight: theme.textWeight
                                        font.pointSize: theme.uiSize
                                    }
                                    HoverHandler { id: vhover; cursorShape: Qt.PointingHandCursor }
                                    TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: win.use(vrow.modelData) }
                                }
                            }
                        }
                    }
                }

                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    visible: !win.hasEditor
                }

                Item {
                    id: editorWrap
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.preferredHeight: win.editorH
                    Layout.minimumHeight: win.editorMin
                    visible: win.hasEditor

                    Rectangle {
                        visible: theme.shadow === 'hard'
                        x: editor.activeFocus ? theme.shadowX + 2 : theme.shadowX
                        y: editor.activeFocus ? theme.shadowY + 2 : theme.shadowY
                        width: editorBox.width
                        height: editorBox.height
                        color: theme.shadowColor
                    }
                    Glow {
                        visible: theme.shadow === 'glow'
                        anchors.fill: editorBox
                        color: editor.activeFocus ? theme.glow : theme.shadowColor
                        r: editorBox.radius
                        spread: editor.activeFocus ? 12 : 8
                        strength: editor.activeFocus ? 1 : 0.45
                    }
                    SoftShadow {
                        dark: theme.dark
                        visible: theme.shadow === 'soft' || theme.shadow === 'paper'
                        anchors.fill: editorBox
                        color: theme.shadowColor
                        r: editorBox.radius
                        depth: theme.shadow === 'paper' ? 0.5 : editor.activeFocus ? 1.3 : 0.8
                    }

                    Rectangle {
                        id: editorBox
                        anchors.fill: parent
                        anchors.rightMargin: theme.shadow === 'hard' ? theme.shadowX + 2 : 0
                        anchors.bottomMargin: theme.shadow === 'hard' ? theme.shadowY + 2 : 0
                        radius: theme.fieldRadius
                        color: theme.field
                        border.width: theme.fieldDeco === 'sunken' ? 0 : theme.btnKind === 'hard' ? 3 : editor.activeFocus ? 2 : 1
                        border.color: theme.btnKind === 'hard' ? theme.shadowColor : editor.activeFocus ? theme.accent : theme.line

                        Bevel { visible: theme.fieldDeco === 'sunken'; sunken: true }

                        Canvas {
                            id: ruled
                            visible: theme.fieldDeco === 'lines'
                            anchors.fill: parent
                            anchors.margins: 2
                            readonly property real step: bodyMetrics.lineSpacing
                            readonly property real shift: editorScroll.contentItem ? editorScroll.contentItem.contentY : 0
                            onShiftChanged: if (visible) requestPaint()
                            onStepChanged: if (visible) requestPaint()
                            onVisibleChanged: if (visible) requestPaint()
                            onHeightChanged: if (visible) requestPaint()
                            onPaint: {
                                var c = getContext('2d')
                                c.clearRect(0, 0, width, height)
                                c.strokeStyle = theme.line
                                c.lineWidth = 1
                                var top = editor.topPadding + editorScroll.anchors.topMargin - 2
                                var first = top + step - ((shift % step) + step) % step - 1.5
                                c.beginPath()
                                for (var y = first; y < height; y += step) {
                                    c.moveTo(0, Math.round(y) + 0.5)
                                    c.lineTo(width, Math.round(y) + 0.5)
                                }
                                c.stroke()
                                c.strokeStyle = '#e59a9a'
                                c.beginPath()
                                c.moveTo(width - 30.5, 0)
                                c.lineTo(width - 30.5, height)
                                c.stroke()
                            }
                        }

                        ScrollView {
                            id: editorScroll
                            anchors.fill: parent
                            anchors.topMargin: 3
                            anchors.bottomMargin: 3
                            anchors.leftMargin: 3
                            anchors.rightMargin: theme.fieldDeco === 'lines' ? 34 : 18
                            clip: true
                            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AlwaysOff }
                            ScrollBar.horizontal: ScrollBar { policy: ScrollBar.AlwaysOff }
                            onHeightChanged: kick.restart()

                            Timer {
                                id: kick
                                interval: 30
                                onTriggered: {
                                    var f = editorScroll.contentItem
                                    var y = f.contentY
                                    f.contentY = y + 1
                                    f.contentY = y
                                }
                            }

                            TextArea {
                                id: editor
                                wrapMode: TextEdit.Wrap
                                selectByMouse: true
                                persistentSelection: false
                                selectionColor: theme.selFill
                                selectedTextColor: theme.selInk
                                color: theme.ink
                                placeholderText: win.inputMode ? win.t('input_placeholder', { key: win.keys('Ctrl+Enter') }) : ''
                                placeholderTextColor: theme.faint
                                font.family: theme.textFont
                                font.weight: theme.textWeight
                                font.pointSize: theme.textSize
                                leftPadding: 16
                                rightPadding: 16
                                topPadding: 12
                                bottomPadding: 12
                                background: null
                                cursorDelegate: caret
                                onTextChanged: {
                                    if (!win.filling) win.replacedEdit = false
                                    win.trackEdit()
                                }
                                onWidthChanged: {
                                    Qt.callLater(win.fitEditor)
                                    layoutLater.restart()
                                }
                                onContentHeightChanged: layoutLater.restart()
                                onFontChanged: {
                                    layoutLater.restart()
                                    Qt.callLater(win.fitEditor)
                                }
                                onActiveFocusChanged: {
                                    if (!activeFocus) return
                                    selection.clear()
                                    if (focusReason === Qt.TabFocusReason) cursorPosition = length
                                }
                                Keys.onPressed: function (event) {
                                    if (win.replacedEdit && event.key === Qt.Key_Z && (event.modifiers & Qt.ControlModifier)) {
                                        win.undoReplace()
                                        event.accepted = true
                                    }
                                }

                                Canvas {
                                    id: markCanvas
                                    z: -1
                                    readonly property var flick: editorScroll.contentItem
                                    width: editor.width
                                    height: Math.max(1, Math.min(editor.height, flick.height + 4))
                                    y: Math.max(0, Math.min(flick.contentY, editor.height - height))
                                    onYChanged: requestPaint()
                                    onHeightChanged: requestPaint()
                                    onWidthChanged: requestPaint()
                                    onPaint: {
                                        var c = getContext('2d')
                                        c.clearRect(0, 0, width, height)
                                        var list = win.segs
                                        var hot = win.hotMark
                                        var flash = win.flashMark
                                        var top = y
                                        var bottom = y + height
                                        for (var i = 0; i < list.length; i++) {
                                            var s = list[i]
                                            if (s.y + s.h < top - 4 || s.y > bottom + 4) continue
                                            var lit = s.m === hot || s.m === flash
                                            theme.drawMark(c, s.k === 'cap' ? 'pick' : s.k, s.x1, s.k === 'cap' ? s.cx : s.x2, s.y - top, s.h, lit)
                                            if (s.k !== 'cap' && s.cx !== undefined) {
                                                c.strokeStyle = theme.amber
                                                c.lineWidth = 2
                                                c.setLineDash([])
                                                c.beginPath()
                                                c.moveTo(s.x1 - 0.5, s.y - top + s.h - 2)
                                                c.lineTo(s.cx + 0.5, s.y - top + s.h - 2)
                                                c.stroke()
                                            }
                                            if (s.m === flash) {
                                                c.strokeStyle = theme.accent
                                                c.lineWidth = 2
                                                c.setLineDash([])
                                                c.beginPath()
                                                c.roundedRect(s.x1 - 4, s.y - top - 1, s.x2 - s.x1 + 8, s.h + 2, 5, 5)
                                                c.stroke()
                                            }
                                        }
                                    }
                                    Connections { target: theme; function onKeyChanged() { markCanvas.requestPaint() } }
                                }

                                HoverHandler {
                                    cursorShape: win.hotMark >= 0 ? Qt.PointingHandCursor : Qt.IBeamCursor
                                    onPointChanged: win.hoverAt(point.position.x, point.position.y)
                                    onHoveredChanged: if (!hovered) {
                                        win.hotMark = -1
                                        win.tipMark = -1
                                    }
                                }
                                TapHandler {
                                    id: markTap
                                    acceptedButtons: Qt.LeftButton
                                    onPressedChanged: if (pressed) {
                                        win.pressFocused = editor.activeFocus
                                        win.tipMark = -1
                                        selection.clear()
                                    }
                                    onTapped: function (ep) {
                                        if (markTap.tapCount > 1 || editor.selectedText.length > 0) return
                                        var m = win.segAt(ep.position.x, ep.position.y)
                                        if (m >= 0 && win.tappable(m)) win.openChooser(m, win.pressFocused ? editor : keyHandler)
                                    }
                                }
                                ToolTip {
                                    id: markTip
                                    parent: editor
                                    visible: win.tipMark >= 0 && !win.chooserOpen && text !== ''
                                    delay: 400
                                    x: win.tipPos.x
                                    y: win.tipPos.y
                                    padding: 6
                                    text: win.tipMark >= 0 ? win.tipFor(win.tipMark) : ''
                                    contentItem: Text {
                                        text: markTip.text
                                        color: theme.ink
                                        font.family: theme.uiFont
                                        font.pointSize: theme.smallSize
                                    }
                                    background: PanelBg { th: theme; r: Math.min(theme.radius, 8) }
                                }
                            }
                        }

                        Item {
                            id: ebar
                            anchors.top: parent.top
                            anchors.bottom: parent.bottom
                            anchors.right: parent.right
                            anchors.topMargin: 6
                            anchors.bottomMargin: 6
                            anchors.rightMargin: theme.fieldDeco === 'lines' ? 36 : 4
                            width: 12
                            readonly property var flick: editorScroll.contentItem
                            readonly property real limit: Math.max(0, flick.contentHeight - flick.height)
                            readonly property bool square: theme.radius < 4
                            visible: limit > 0

                            Rectangle {
                                anchors.fill: parent
                                anchors.leftMargin: 2
                                anchors.rightMargin: 2
                                radius: ebar.square ? 0 : 4
                                color: theme.track
                                border.width: theme.btnKind === 'hard' ? 2 : 0
                                border.color: theme.shadowColor
                            }
                            Canvas {
                                id: ticks
                                anchors.fill: parent
                                onHeightChanged: requestPaint()
                                onPaint: {
                                    var c = getContext('2d')
                                    c.clearRect(0, 0, width, height)
                                    var list = win.segs
                                    var total = Math.max(1, editor.height)
                                    for (var i = 0; i < list.length; i++) {
                                        var s = list[i]
                                        c.fillStyle = s.k === 'bad' ? theme.red : s.k === 'fixed' ? theme.green : theme.amber
                                        c.fillRect(1, Math.round((s.y + s.h / 2) / total * height) - 1, width - 2, 2)
                                    }
                                }
                                Connections { target: theme; function onKeyChanged() { ticks.requestPaint() } }
                            }
                            Rectangle {
                                id: ethumb
                                x: 1
                                width: parent.width - 2
                                height: ebar.flick.contentHeight > 0 ? Math.max(36, ebar.height * ebar.flick.height / ebar.flick.contentHeight) : 36
                                y: ebar.limit > 0 ? (ebar.height - height) * Math.max(0, Math.min(1, ebar.flick.contentY / ebar.limit)) : 0
                                radius: ebar.square ? 0 : 5
                                color: ebarArea.pressed ? theme.accent : ebarArea.containsMouse ? theme.thumbHot : theme.thumb
                                opacity: 0.75
                                Bevel { visible: theme.shadow === 'bevel'; deep: false }
                            }
                            MouseArea {
                                id: ebarArea
                                anchors.fill: parent
                                hoverEnabled: true
                                preventStealing: true
                                cursorShape: Qt.ArrowCursor
                                property real grab: 0
                                function move(y) {
                                    var room = ebar.height - ethumb.height
                                    var t = room > 0 ? Math.max(0, Math.min(1, (y - grab) / room)) : 0
                                    editorWheelAnim.stop()
                                    ebar.flick.contentY = t * ebar.limit
                                }
                                onPressed: function (m) {
                                    if (m.y >= ethumb.y && m.y <= ethumb.y + ethumb.height) grab = m.y - ethumb.y
                                    else {
                                        grab = ethumb.height / 2
                                        move(m.y)
                                    }
                                }
                                onPositionChanged: function (m) {
                                    if (pressed) move(m.y)
                                }
                                onWheel: function (w) { win.wheelOn(editorScroll.contentItem, editorWheelAnim, w.angleDelta.y, w.pixelDelta.y, w.phase) }
                            }
                        }
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    visible: win.hasEditor && (win.live.length > 0 || win.replacedEdit || (win.modified && !win.inputMode))
                    spacing: 8

                    Swatch { th: theme; kind: 'bad'; visible: win.markKinds.bad }
                    SelText { visible: win.markKinds.bad; sel: selection; order: 5000; text: win.t('legend_error'); color: theme.muted; font.family: theme.uiFont; font.pointSize: theme.smallSize }
                    Item { width: 6; height: 1; visible: win.markKinds.bad }
                    Swatch { th: theme; kind: 'fixed'; visible: win.markKinds.fixed }
                    SelText { visible: win.markKinds.fixed; sel: selection; order: 5001; text: win.t('legend_fixed'); color: theme.muted; font.family: theme.uiFont; font.pointSize: theme.smallSize }
                    Item { width: 6; height: 1; visible: win.markKinds.fixed }
                    Swatch { th: theme; kind: 'pick'; visible: win.markKinds.pick }
                    SelText { visible: win.markKinds.pick; sel: selection; order: 5002; text: win.t('legend_unclear'); color: theme.muted; font.family: theme.uiFont; font.pointSize: theme.smallSize }
                    Item { Layout.fillWidth: true }
                    SelText {
                        Layout.fillWidth: true
                        sel: selection
                        order: 5003
                        horizontalAlignment: Text.AlignRight
                        text: win.replacedEdit ? (win.inputMode ? win.t('status_replaced_input', { key: win.keys('Ctrl+Z') }) : win.t('status_replaced', { key: win.keys('Ctrl+Z') }))
                            : (win.modified && !win.inputMode) ? win.t('status_modified')
                            : win.markKinds.tap ? (win.isOrig ? '' : win.t('status_tap')) : ''
                        color: win.replacedEdit || win.modified ? theme.accent : theme.muted
                        font.family: theme.uiFont
                        font.pointSize: theme.smallSize
                    }
                }

                RowLayout {
                    Layout.fillWidth: true
                    spacing: 12

                    Item {
                        id: keyBox
                        Layout.fillWidth: true
                        implicitHeight: keyRow.implicitHeight
                        readonly property int fit: {
                            var n = 0
                            for (var i = 0; i < measure.count; i++) {
                                var it = measure.itemAt(i)
                                if (!it || it.x + it.width > keyBox.width) break
                                n = i + 1
                            }
                            return n
                        }
                        Row {
                            opacity: 0
                            enabled: false
                            spacing: 16
                            Repeater {
                                id: measure
                                model: win.keyHints
                                delegate: Key {
                                    required property var modelData
                                    th: theme
                                    cap: modelData[0]
                                    text: modelData[1]
                                }
                            }
                        }
                        Row {
                            id: keyRow
                            spacing: 16
                            anchors.verticalCenter: parent.verticalCenter
                            Repeater {
                                model: win.keyHints.slice(0, keyBox.fit)
                                delegate: Key {
                                    required property var modelData
                                    th: theme
                                    cap: modelData[0]
                                    text: modelData[1]
                                }
                            }
                        }
                    }
                    Row {
                        spacing: 12
                        Btn { th: theme; label: win.t('btn_cancel'); onClicked: win.quit(0) }
                        Btn {
                            th: theme
                            visible: win.inputMode
                            label: win.busy ? win.t('btn_working') : win.t('btn_fix')
                            primary: win.needsFix
                            onClicked: win.submit()
                        }
                        Btn {
                            objectName: 'copy'
                            th: theme
                            label: win.t('btn_copy')
                            primary: !win.needsFix
                            enabled: win.hasEditor
                            onClicked: win.copyResult()
                        }
                    }
                }
            }
        }

        Item {
            id: side
            x: win.rtl ? 0 : mainArea.width
            width: win.sideW
            height: parent.height
            visible: win.sideShown

            PanelBg {
                id: sideBg
                th: theme
                anchors.fill: parent
                anchors.leftMargin: 6
                anchors.rightMargin: 24
                anchors.topMargin: 20
                anchors.bottomMargin: 24
                r: Math.min(theme.radius, 18)
            }
            Loader {
                id: sideLoader
                anchors.fill: sideBg
                anchors.margins: 14
                source: win.sideMode === 'gallery' ? 'Gallery.qml' : win.sideMode === 'changes' ? 'Changes.qml' : ''
            }
        }
    }

    Component {
        id: caret
        Rectangle {
            id: caretBox
            width: 2
            color: theme.ink
            visible: editor.activeFocus && editor.selectedText.length === 0
            function wake() {
                blink.stop()
                opacity = 1
                if (editor.activeFocus) blink.start()
            }
            SequentialAnimation {
                id: blink
                running: editor.activeFocus
                loops: Animation.Infinite
                PauseAnimation { duration: 1100 }
                NumberAnimation { target: caretBox; property: 'opacity'; to: 0; duration: 380; easing.type: Easing.InOutSine }
                PauseAnimation { duration: 420 }
                NumberAnimation { target: caretBox; property: 'opacity'; to: 1; duration: 380; easing.type: Easing.InOutSine }
            }
            Connections {
                target: editor
                function onCursorPositionChanged() { caretBox.wake() }
                function onTextChanged() { caretBox.wake() }
                function onActiveFocusChanged() { caretBox.wake() }
            }
        }
    }

    NumberAnimation {
        id: editorWheelAnim
        target: editorScroll.contentItem
        property: 'contentY'
        duration: 140
        easing.type: Easing.OutCubic
    }

    readonly property int wheelLines: 3

    function wheelOn(flick, anim, angle, pixel, phase) {
        var limit = Math.max(0, flick.contentHeight - flick.height)
        var notch = angle !== 0 && Math.abs(angle) % 120 === 0
        var gesture = phase !== undefined && phase !== Qt.NoScrollPhase
        if (pixel !== 0 && (gesture || (phase === undefined && !notch))) {
            anim.stop()
            flick.contentY = Math.max(0, Math.min(limit, flick.contentY - pixel * 1.6))
            return
        }
        if (angle === 0) return
        var from = anim.running ? anim.to : flick.contentY
        var to = Math.max(0, Math.min(limit, from - angle / 120 * bodyMetrics.lineSpacing * wheelLines))
        anim.stop()
        anim.from = flick.contentY
        anim.to = to
        anim.start()
    }

    WheelHandler {
        parent: editorScroll
        acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
        onWheel: function (event) { win.wheelOn(editorScroll.contentItem, editorWheelAnim, event.angleDelta.y, event.pixelDelta.y, event.phase) }
    }

    Item {
        id: layer
        anchors.fill: parent
        z: 1000

        property point last: Qt.point(0, 0)

        function covers(box, x, y) {
            if (!box || !box.visible) return false
            var p = box.mapToItem(layer, 0, 0)
            return x >= p.x && x <= p.x + box.width && y >= p.y && y <= p.y + box.height
        }

        containmentMask: QtObject {
            function contains(p: point): bool {
                return !layer.covers(editorBox, p.x, p.y) && !layer.covers(side, p.x, p.y) && !layer.covers(variants, p.x, p.y)
            }
        }

        DragHandler {
            id: dragSel
            target: null
            acceptedButtons: Qt.LeftButton
            grabPermissions: PointerHandler.CanTakeOverFromItems | PointerHandler.CanTakeOverFromHandlersOfDifferentType
            onActiveChanged: {
                if (active) {
                    var p = centroid.scenePressPosition
                    editor.deselect()
                    selection.begin(p.x, p.y)
                }
            }
            onCentroidChanged: {
                if (!active) return
                layer.last = centroid.scenePosition
                selection.update(layer.last.x, layer.last.y)
            }
        }

        TapHandler {
            id: tapSel
            acceptedButtons: Qt.LeftButton
            grabPermissions: PointerHandler.ApprovesTakeOverByAnything
            onPressedChanged: {
                if (!pressed) return
                if (chooserLoader.item) chooserLoader.item.close()
                editor.deselect()
                selection.clear()
            }
            onTapped: function (ep) {
                if (tapSel.tapCount === 2) selection.wordAt(ep.position.x, ep.position.y, false)
                else if (tapSel.tapCount >= 3) selection.wordAt(ep.position.x, ep.position.y, true)
            }
        }
    }
}
