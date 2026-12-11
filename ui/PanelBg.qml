import QtQuick

Item {
    id: panel
    required property var th
    property real r: Math.min(th.radius, 16)
    Rectangle {
        visible: panel.th.shadow === 'hard'
        x: 5
        y: 5
        width: parent.width
        height: parent.height
        color: panel.th.shadowColor
    }
    SoftShadow {
        visible: panel.th.shadow === 'soft' || panel.th.shadow === 'paper'
        color: panel.th.shadowColor
        r: panelFace.radius
        depth: 1.8
        dark: panel.th.dark
    }
    Glow {
        visible: panel.th.shadow === 'glow'
        color: panel.th.glow
        r: panelFace.radius
        spread: 12
        strength: 0.9
    }
    Rectangle {
        id: panelFace
        anchors.fill: parent
        radius: parent.r
        color: Qt.rgba(panel.th.surface.r, panel.th.surface.g, panel.th.surface.b, 1)
        border.width: panel.th.shadow === 'bevel' ? 0 : panel.th.btnKind === 'hard' ? 3 : 1
        border.color: panel.th.btnKind === 'hard' ? panel.th.shadowColor : panel.th.shadow === 'glow' ? panel.th.glow : panel.th.line
        Bevel { visible: panel.th.shadow === 'bevel' }
    }
}
