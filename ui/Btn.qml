import QtQuick

Item {
    id: btn
    property string label: ''
    property string spoken: label
    property bool primary: false
    property bool compact: false
    property bool done: false
    required property var th
    signal clicked
    readonly property string kind: th.btnKind
    readonly property bool down: press.pressed
    readonly property bool over: hover.hovered
    readonly property bool lit: !done && (primary || over)
    readonly property real shift: kind === 'hard' && down ? 4 : kind === 'bevel' && down ? 1 : 0
    implicitWidth: Math.max(compact ? 0 : 118, caption.implicitWidth + (compact ? 26 : 44))
    implicitHeight: Math.round(th.base * (compact ? 2.5 : 3.3))
    opacity: enabled ? 1 : 0.55
    Accessible.role: Accessible.Button
    Accessible.name: spoken
    Accessible.focusable: true
    Accessible.onPressAction: if (enabled && !done) clicked()

    Rectangle {
        visible: btn.kind === 'hard' && !btn.done && !btn.down
        x: 4
        y: 4
        width: parent.width
        height: parent.height
        color: btn.th.shadowColor
    }
    Glow {
        visible: btn.kind === 'neon' && btn.lit
        color: btn.th.glow
        spread: btn.primary ? 12 : 8
        r: face.radius
        strength: btn.down ? 1.4 : 1
    }
    Rectangle {
        id: face
        x: btn.kind === 'hard' ? btn.shift : 0
        y: btn.kind === 'hard' ? btn.shift : 0
        width: parent.width
        height: parent.height
        rotation: btn.kind === 'ink' && btn.primary ? -1.4 : 0
        antialiasing: true
        radius: btn.kind === 'pill' ? height / 2 : btn.th.btnRadius
        readonly property color fillColor: {
            var t = btn.th
            if (btn.done) return 'transparent'
            switch (btn.kind) {
            case 'hard': return btn.primary ? t.primary : (btn.over ? t.hoverFill : t.surface)
            case 'bevel': return t.surface
            case 'neon': return btn.primary ? t.primary : (btn.over ? t.hoverFill : 'transparent')
            case 'pill': return btn.primary ? t.primary : (btn.over ? t.hoverFill : t.surface)
            default: return btn.primary ? (btn.down ? Qt.darker(t.primary, 1.15) : btn.over ? Qt.lighter(t.primary, 1.08) : t.primary) : (btn.over ? t.hoverFill : 'transparent')
            }
        }
        color: fillColor
        border.width: {
            if (btn.done) return 0
            switch (btn.kind) {
            case 'hard': return 3
            case 'bevel': return 0
            case 'neon': return btn.primary ? 0 : 1.5
            case 'ink': return btn.primary ? 0 : 1.6
            case 'pill': return btn.primary ? 0 : 1.5
            default: return btn.primary ? 0 : 1
            }
        }
        border.color: btn.kind === 'hard' ? btn.th.shadowColor : btn.kind === 'neon' ? (btn.over ? btn.th.glow : btn.th.edge) : btn.kind === 'ink' ? btn.th.accent : btn.kind === 'soft' ? btn.th.edge : btn.th.line

        Rectangle {
            anchors.fill: parent
            visible: btn.primary && !btn.done && btn.th.accentGradient && (btn.kind === 'soft' || btn.kind === 'pill' || btn.kind === 'neon')
            radius: parent.radius
            opacity: btn.down ? 0.85 : btn.over ? 0.94 : 1
            gradient: Gradient {
                orientation: Gradient.Horizontal
                GradientStop { position: 0; color: btn.th.primary }
                GradientStop { position: 1; color: btn.th.primary2 }
            }
        }
        Rectangle {
            anchors.fill: parent
            anchors.margins: -1
            visible: btn.kind === 'bevel' && btn.primary && !btn.done
            color: 'transparent'
            border.width: 1
            border.color: '#000000'
        }
        Bevel {
            visible: btn.kind === 'bevel' && !btn.done
            sunken: btn.down
        }
        Rectangle {
            visible: btn.kind === 'bevel' && btn.activeFocus
            anchors.fill: parent
            anchors.margins: 4
            color: 'transparent'
            border.width: 1
            border.color: '#000000'
        }
    }
    Text {
        id: caption
        anchors.centerIn: face
        anchors.horizontalCenterOffset: btn.kind === 'bevel' ? btn.shift : 0
        anchors.verticalCenterOffset: btn.kind === 'bevel' ? btn.shift : 0
        rotation: face.rotation
        text: btn.label
        color: {
            var t = btn.th
            if (btn.done) return t.muted
            switch (btn.kind) {
            case 'hard': return btn.primary ? t.accentInk : t.ink
            case 'bevel': return t.ink
            case 'ink': return btn.primary ? t.accentInk : t.accent
            default: return btn.primary ? t.accentInk : t.ink
            }
        }
        font.family: btn.kind === 'ink' ? btn.th.keyFont : btn.th.uiFont
        font.pointSize: btn.kind === 'ink' ? btn.th.base * (btn.compact ? 1.25 : 1.45) : btn.th.uiSize * (btn.compact ? 0.98 : 1.05)
        font.weight: btn.primary ? btn.th.strongWeight : btn.th.uiWeight
    }
    HoverHandler { id: hover; enabled: !btn.done; cursorShape: Qt.PointingHandCursor }
    TapHandler { id: press; enabled: !btn.done; gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: btn.clicked() }
}
