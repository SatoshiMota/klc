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
    color: '#e4e8ee'

    property string stateFile: Qt.application.arguments[Qt.application.arguments.length - 1]
    property var st: ({ chat: false, name: '', status: '', avatar: '#5b8def', messages: [], input: '', typing: 0, selected: false, keys: [], platforms: [], caption: '', shadow: null, dim: false })
    property string seen: ''
    property var pill: ({ keys: [], platforms: [], caption: '' })
    readonly property bool pillOn: (st.keys || []).length > 0 || (st.platforms || []).length > 0 || !!st.caption
    onStChanged: if ((st.keys || []).length > 0 || (st.platforms || []).length > 0 || !!st.caption) pill = st

    Timer {
        interval: 30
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
        cursorShape: root.st.cursor ? Qt.ArrowCursor : Qt.BlankCursor
    }

    Rectangle {
        anchors.fill: parent
        gradient: Gradient {
            GradientStop { position: 0; color: '#eef1f6' }
            GradientStop { position: 1; color: '#d3dae4' }
        }
    }

    Item {
        id: chat
        x: 80
        y: 28
        width: parent.width - 160
        height: parent.height - 56
        opacity: root.st.chat ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 350 } }

        Repeater {
            model: [[18, 0.05], [10, 0.07], [4, 0.10]]
            delegate: Rectangle {
                required property var modelData
                x: -modelData[0]
                y: -modelData[0] + modelData[0] / 2
                width: chat.width + modelData[0] * 2
                height: chat.height + modelData[0] * 2
                radius: 16 + modelData[0]
                color: Qt.rgba(0.12, 0.16, 0.22, modelData[1])
            }
        }

        Rectangle {
            anchors.fill: parent
            radius: 16
            color: '#ffffff'
            border.color: '#d3d9e1'
            clip: true

            Rectangle {
                id: head
                width: parent.width
                height: 74
                color: '#f6f7f9'
                Rectangle { anchors.bottom: parent.bottom; width: parent.width; height: 1; color: '#e3e7ec' }
                Rectangle {
                    id: face
                    x: 24
                    anchors.verticalCenter: parent.verticalCenter
                    width: 46
                    height: 46
                    radius: 23
                    color: root.st.avatar || '#5b8def'
                    Text {
                        anchors.centerIn: parent
                        text: (root.st.name || ' ').charAt(0)
                        color: '#ffffff'
                        font.pixelSize: 22
                        font.weight: Font.DemiBold
                    }
                }
                Column {
                    anchors.left: face.right
                    anchors.leftMargin: 14
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: 2
                    Text { text: root.st.name || ''; color: '#1d2430'; font.pixelSize: 21; font.weight: Font.DemiBold }
                    Text { text: root.st.status || ''; color: '#4f9a5c'; font.pixelSize: 15 }
                }
            }

            ListModel { id: said }

            Connections {
                target: root
                function onStChanged() {
                    var list = root.st.messages || []
                    var same = said.count <= list.length
                    for (var i = 0; same && i < said.count; i++) same = said.get(i).text === list[i].text && said.get(i).me === !!list[i].me
                    if (!same) said.clear()
                    for (var j = said.count; j < list.length; j++) said.append({ text: list[j].text, me: !!list[j].me, fresh: same && said.count > 0 })
                }
            }

            Column {
                id: feed
                x: 28
                width: parent.width - 56
                anchors.bottom: bar.top
                anchors.bottomMargin: 18
                spacing: 12
                Repeater {
                    model: said
                    delegate: Item {
                        id: msg
                        required property string text
                        required property bool me
                        required property bool fresh
                        width: feed.width
                        height: bubble.height
                        opacity: fresh ? 0 : 1
                        Component.onCompleted: opacity = 1
                        Behavior on opacity { NumberAnimation { duration: 260 } }
                        Rectangle {
                            id: bubble
                            x: msg.me ? msg.width - width : 0
                            width: Math.min(msg.width * 0.72, words.implicitWidth + 36)
                            height: words.implicitHeight + 24
                            radius: 18
                            color: msg.me ? '#dcebff' : '#f0f2f5'
                            Text {
                                id: words
                                x: 18
                                y: 12
                                width: Math.min(msg.width * 0.72 - 36, implicitWidth)
                                wrapMode: Text.Wrap
                                text: msg.text
                                color: '#1d2430'
                                font.pixelSize: 23
                            }
                        }
                    }
                }
            }

            Rectangle {
                id: bar
                anchors.bottom: parent.bottom
                width: parent.width
                height: 96
                color: '#ffffff'
                Rectangle { width: parent.width; height: 1; color: '#e3e7ec' }
                Rectangle {
                    id: field
                    x: 24
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - 24 - 24 - 56 - 14
                    height: 60
                    radius: 30
                    color: '#f2f4f7'
                    border.color: '#e1e5ea'
                    clip: true
                    TextEdit {
                        id: body
                        x: 24
                        anchors.verticalCenter: parent.verticalCenter
                        width: parent.width - 48
                        readOnly: true
                        wrapMode: TextEdit.NoWrap
                        text: (root.st.input || '').slice(0, shown)
                        color: '#1d2430'
                        selectionColor: '#a9c8ff'
                        selectedTextColor: '#1d2430'
                        font.pixelSize: 24
                        property int shown: 0
                        property int upto: 0
                        onUptoChanged: select(0, upto)
                        NumberAnimation {
                            id: typer
                            target: body
                            property: 'shown'
                            easing.type: Easing.Linear
                        }
                        NumberAnimation {
                            id: sweep
                            target: body
                            property: 'upto'
                            from: 0
                            duration: 450
                            easing.type: Easing.InOutQuad
                        }
                        Connections {
                            target: root
                            function onStChanged() {
                                var full = (root.st.input || '').length
                                if (root.st.typing > 0 && body.shown < full && !typer.running) {
                                    typer.from = 0
                                    typer.to = full
                                    typer.duration = root.st.typing
                                    typer.start()
                                } else if (!(root.st.typing > 0)) {
                                    typer.stop()
                                    body.shown = full
                                }
                                if (root.st.selected && !sweep.running && body.upto === 0) {
                                    sweep.to = full
                                    sweep.start()
                                }
                                if (!root.st.selected) {
                                    sweep.stop()
                                    body.upto = 0
                                    body.deselect()
                                }
                            }
                        }
                    }
                    Rectangle {
                        visible: !root.st.selected && caret.on
                        x: body.x + Math.min(body.width, body.contentWidth) + 2
                        anchors.verticalCenter: parent.verticalCenter
                        width: 2
                        height: 30
                        color: '#1f5fd6'
                    }
                    Timer {
                        id: caret
                        property bool on: true
                        interval: 530
                        repeat: true
                        running: true
                        onTriggered: on = !on
                    }
                }
                Rectangle {
                    anchors.right: parent.right
                    anchors.rightMargin: 24
                    anchors.verticalCenter: parent.verticalCenter
                    width: 56
                    height: 56
                    radius: 28
                    color: '#1f5fd6'
                    Canvas {
                        anchors.fill: parent
                        onPaint: {
                            var c = getContext('2d')
                            c.fillStyle = '#ffffff'
                            c.beginPath()
                            c.moveTo(19, 17)
                            c.lineTo(40, 28)
                            c.lineTo(19, 39)
                            c.lineTo(22, 29.5)
                            c.lineTo(31, 28)
                            c.lineTo(22, 26.5)
                            c.closePath()
                            c.fill()
                        }
                    }
                }
            }
        }
    }

    Rectangle {
        anchors.fill: parent
        color: '#141a23'
        opacity: root.st.dim ? 0.18 : 0
        Behavior on opacity { NumberAnimation { duration: 250 } }
    }

    Item {
        visible: !!root.st.shadow
        x: root.st.shadow ? root.st.shadow[0] : 0
        y: root.st.shadow ? root.st.shadow[1] : 0
        width: root.st.shadow ? root.st.shadow[2] : 0
        height: root.st.shadow ? root.st.shadow[3] : 0
        Repeater {
            model: [[26, 0.05], [16, 0.07], [9, 0.09], [3, 0.14]]
            delegate: Rectangle {
                required property var modelData
                x: -modelData[0]
                y: -modelData[0] + modelData[0] / 2
                width: parent.width + modelData[0] * 2
                height: parent.height + modelData[0] * 2
                radius: modelData[0] + 6
                color: Qt.rgba(0.08, 0.11, 0.16, modelData[1])
            }
        }
    }

    Rectangle {
        id: panel
        anchors.horizontalCenter: parent.horizontalCenter
        y: root.pill.low ? root.height - height - Math.round((root.pill.low - height) / 2) : 96
        width: content.width + 52
        height: content.height + 30
        radius: 18
        color: '#141a23'
        opacity: root.pillOn ? 0.96 : 0
        Behavior on opacity { NumberAnimation { duration: 160 } }

        Column {
            id: content
            anchors.centerIn: parent
            spacing: 12

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: text !== ''
                text: root.pill.caption || ''
                color: '#ffffff'
                font.pixelSize: 26
                font.weight: Font.DemiBold
            }

            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: (root.pill.keys || []).length > 0
                spacing: 10
                Repeater {
                    model: root.pill.keys || []
                    delegate: Keycap { required property string modelData; label: modelData }
                }
            }

            Row {
                anchors.horizontalCenter: parent.horizontalCenter
                visible: (root.pill.platforms || []).length > 0
                spacing: 0
                Repeater {
                    model: root.pill.platforms || []
                    delegate: Row {
                        required property var modelData
                        required property int index
                        spacing: 0
                        Rectangle {
                            visible: index > 0
                            width: 1
                            height: 64
                            anchors.verticalCenter: parent.verticalCenter
                            color: '#3a4555'
                        }
                        Column {
                            leftPadding: 24
                            rightPadding: 24
                            spacing: 8
                            Text {
                                anchors.horizontalCenter: parent.horizontalCenter
                                text: modelData[0]
                                color: '#9fb0c6'
                                font.pixelSize: 17
                                font.weight: Font.Medium
                            }
                            Row {
                                anchors.horizontalCenter: parent.horizontalCenter
                                spacing: 7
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
        width: Math.max(50, capText.implicitWidth + 26)
        height: 50
        radius: 9
        color: '#f5f7fa'
        border.color: '#ffffff'
        Rectangle {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            height: 5
            radius: 9
            color: '#c4ccd6'
        }
        Text {
            id: capText
            anchors.centerIn: parent
            anchors.verticalCenterOffset: -2
            text: parent.label
            color: '#141a23'
            font.pixelSize: 23
            font.weight: Font.Bold
        }
    }
}
