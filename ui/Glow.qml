import QtQuick

Loader {
    id: glow
    property color color: 'white'
    property real spread: 10
    property real r: 10
    property real strength: 1
    anchors.fill: parent
    active: visible
    sourceComponent: Component {
        Item {
            Repeater {
                model: 4
                Rectangle {
                    required property int index
                    readonly property real d: (index + 1) * glow.spread / 4
                    x: -d
                    y: -d
                    width: parent.width + 2 * d
                    height: parent.height + 2 * d
                    radius: glow.r + d
                    color: 'transparent'
                    border.width: glow.spread / 4 + 0.5
                    border.color: Qt.rgba(glow.color.r, glow.color.g, glow.color.b, glow.strength * 0.16 * (1 - index / 4))
                }
            }
        }
    }
}
