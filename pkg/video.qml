import QtQuick
import QtQuick.Window

Window {
    id: root
    title: 'klc-video-stage'
    flags: Qt.FramelessWindowHint
    x: 0
    y: 0
    width: Screen.width
    height: Screen.height
    visible: true
    color: '#dfe3e9'

    property string stateFile: Qt.application.arguments[Qt.application.arguments.length - 1]
    property var st: ({ text: '', title: '', selected: false, caption: '', keys: [], platforms: [], shadow: null, end: false, endTitle: '', endLine: '' })
    property string seen: ''
    property var cap: ({ caption: '', keys: [], platforms: [] })
    readonly property bool capOn: !st.end && (!!st.caption || (st.keys || []).length > 0 || (st.platforms || []).length > 0)
    onStChanged: if (!st.end && (st.caption || (st.keys || []).length > 0 || (st.platforms || []).length > 0)) cap = st
    readonly property int band: 240

    Timer {
        interval: 40
        repeat: true
        running: true
        onTriggered: {
            var x = new XMLHttpRequest()
            x.open('GET', 'file://' + root.stateFile)
            x.onreadystatechange = function () {
                if (x.readyState !== XMLHttpRequest.DONE || !x.responseText || x.responseText === root.seen) return
                try {
                    root.st = JSON.parse(x.responseText)
                    root.seen = x.responseText
                } catch (e) {}
            }
            x.send()
        }
    }

    MouseArea {
        anchors.fill: parent
        z: 10
        acceptedButtons: Qt.NoButton
        cursorShape: Qt.ArrowCursor
    }

    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0; color: '#eef1f5' }
            GradientStop { position: 1; color: '#cfd6df' }
        }
    }

    Rectangle {
        id: editor
        x: Math.round((parent.width - width) / 2)
        y: 90
        width: 1280
        height: 440
        radius: 12
        color: '#ffffff'
        border.color: '#c3c9d2'
        opacity: root.st.end ? 0 : 1
        Behavior on opacity { NumberAnimation { duration: 400 } }

        Rectangle {
            width: parent.width
            height: 48
            radius: 12
            color: '#f3f4f6'
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 12; color: '#f3f4f6' }
            Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: '#dde1e6' }
            Row {
                x: 18
                anchors.verticalCenter: parent.verticalCenter
                spacing: 8
                Repeater {
                    model: ['#ff5f57', '#febc2e', '#28c840']
                    delegate: Rectangle { required property string modelData; width: 13; height: 13; radius: 7; color: modelData }
                }
            }
            Text {
                anchors.centerIn: parent
                text: root.st.title || ''
                color: '#3b4250'
                font.pixelSize: 18
                font.weight: Font.Medium
            }
        }

        TextEdit {
            id: body
            x: 30
            y: 74
            width: parent.width - 60
            readOnly: true
            wrapMode: TextEdit.Wrap
            text: root.st.text || ''
            color: '#1d2430'
            selectionColor: '#a9c8ff'
            selectedTextColor: '#1d2430'
            font.pixelSize: 30
            property int upto: 0
            onUptoChanged: select(0, upto)
            NumberAnimation {
                id: sweep
                target: body
                property: 'upto'
                from: 0
                to: body.length
                duration: 800
                easing.type: Easing.InOutQuad
            }
            Connections {
                target: root
                function onStChanged() {
                    if (root.st.selected && !sweep.running && body.upto === 0) sweep.start()
                    if (!root.st.selected) {
                        sweep.stop()
                        body.upto = 0
                        body.deselect()
                    }
                }
            }
        }
    }

    Item {
        visible: !!root.st.shadow && !root.st.end
        x: root.st.shadow ? root.st.shadow[0] : 0
        y: root.st.shadow ? root.st.shadow[1] : 0
        width: root.st.shadow ? root.st.shadow[2] : 0
        height: root.st.shadow ? root.st.shadow[3] : 0
        Repeater {
            model: [[22, 0.05], [14, 0.07], [8, 0.09], [3, 0.14]]
            delegate: Rectangle {
                required property var modelData
                x: -modelData[0]
                y: -modelData[0] + modelData[0] / 2
                width: parent.width + modelData[0] * 2
                height: parent.height + modelData[0] * 2
                radius: modelData[0] + 4
                color: Qt.rgba(0.12, 0.16, 0.22, modelData[1])
            }
        }
    }

    Column {
        anchors.centerIn: parent
        anchors.verticalCenterOffset: -60
        spacing: 22
        opacity: root.st.end ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 500 } }
        Image {
            anchors.horizontalCenter: parent.horizontalCenter
            source: root.st.logo || ''
            sourceSize.width: 160
            sourceSize.height: 160
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: 'KLC'
            color: '#1d2430'
            font.pixelSize: 72
            font.bold: true
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: root.st.endTitle || ''
            color: '#3b4250'
            font.pixelSize: 32
        }
        Text {
            anchors.horizontalCenter: parent.horizontalCenter
            text: 'github.com/SatoshiMota/klc'
            color: '#1f5fd6'
            font.pixelSize: 30
        }
    }

    Rectangle {
        id: panel
        anchors.horizontalCenter: parent.horizontalCenter
        y: parent.height - root.band + Math.round((root.band - height) / 2)
        width: Math.max(560, content.width + 72)
        height: content.height + 44
        radius: 20
        color: '#141a23'
        opacity: root.capOn ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 180 } }

        Column {
            id: content
            anchors.centerIn: parent
            spacing: 16

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: text !== ''
                text: root.cap.caption || ''
                color: '#ffffff'
                font.pixelSize: 38
                font.weight: Font.DemiBold
            }

            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: (root.cap.keys || []).length > 0
                spacing: 12
                Repeater {
                    model: root.cap.keys || []
                    delegate: Keycap { required property string modelData; label: modelData }
                }
            }

            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: (root.cap.platforms || []).length > 0
                spacing: 0
                Repeater {
                    model: root.cap.platforms || []
                    delegate: Row {
                        required property var modelData
                        required property int index
                        spacing: 0
                        Rectangle {
                            visible: index > 0
                            width: 1
                            height: 78
                            anchors.verticalCenter: parent.verticalCenter
                            color: '#3a4555'
                        }
                        Column {
                            leftPadding: 34
                            rightPadding: 34
                            spacing: 10
                            Text {
                                anchors.horizontalCenter: parent.horizontalCenter
                                text: modelData[0]
                                color: '#9fb0c6'
                                font.pixelSize: 22
                                font.weight: Font.Medium
                            }
                            Row {
                                anchors.horizontalCenter: parent.horizontalCenter
                                spacing: 8
                                Repeater {
                                    model: modelData[1]
                                    delegate: Keycap { required property string modelData; label: modelData }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    component Keycap: Rectangle {
        property string label: ''
        width: Math.max(62, capText.implicitWidth + 32)
        height: 62
        radius: 10
        color: '#f5f7fa'
        border.color: '#ffffff'
        Rectangle {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            height: 6
            radius: 10
            color: '#c4ccd6'
        }
        Text {
            id: capText
            anchors.centerIn: parent
            anchors.verticalCenterOffset: -2
            text: parent.label
            color: '#141a23'
            font.pixelSize: 29
            font.weight: Font.Bold
        }
    }
}
