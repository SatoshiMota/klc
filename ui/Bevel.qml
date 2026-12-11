import QtQuick

Loader {
    id: bevel
    property bool sunken: false
    property bool deep: true
    anchors.fill: parent
    active: visible
    sourceComponent: Component {
        Item {
            readonly property color light: '#ffffff'
            readonly property color mid: '#808080'
            readonly property color dark: '#000000'
            readonly property color soft: '#dfdfdf'
            Rectangle { x: 0; y: 0; width: parent.width; height: 1; color: bevel.sunken ? parent.mid : parent.light }
            Rectangle { x: 0; y: 0; width: 1; height: parent.height; color: bevel.sunken ? parent.mid : parent.light }
            Rectangle { x: 0; y: parent.height - 1; width: parent.width; height: 1; color: bevel.sunken ? parent.light : parent.dark }
            Rectangle { x: parent.width - 1; y: 0; width: 1; height: parent.height; color: bevel.sunken ? parent.light : parent.dark }
            Rectangle { visible: bevel.deep; x: 1; y: 1; width: parent.width - 2; height: 1; color: bevel.sunken ? parent.dark : parent.soft }
            Rectangle { visible: bevel.deep; x: 1; y: 1; width: 1; height: parent.height - 2; color: bevel.sunken ? parent.dark : parent.soft }
            Rectangle { visible: bevel.deep; x: 1; y: parent.height - 2; width: parent.width - 2; height: 1; color: bevel.sunken ? parent.soft : parent.mid }
            Rectangle { visible: bevel.deep; x: parent.width - 2; y: 1; width: 1; height: parent.height - 2; color: bevel.sunken ? parent.soft : parent.mid }
        }
    }
}
