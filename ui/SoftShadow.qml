import QtQuick

Loader {
    id: soft
    property color color: 'black'
    property real r: 12
    property real depth: 1
    property bool dark: false
    anchors.fill: parent
    active: visible
    sourceComponent: Component {
        Item {
            Repeater {
                model: 5
                Rectangle {
                    required property int index
                    readonly property real d: index * 2.4 * soft.depth
                    x: -d * 0.6
                    y: d * 0.55 + 1
                    width: parent.width + d * 1.2
                    height: parent.height + d * 0.6
                    radius: soft.r + d
                    color: Qt.rgba(soft.color.r, soft.color.g, soft.color.b, (0.05 - index * 0.008) * soft.depth * (soft.dark ? 3 : 1))
                }
            }
        }
    }
}
