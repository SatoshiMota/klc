import QtQuick
import QtQuick.Controls

Item {
    id: panel
    readonly property int count: win.entries.length

    function esc(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    }

    function line(e) {
        var muted = theme.muted.toString()
        var b = e.b === '' ? '' : '<b>' + esc(e.b) + (e.q ? '?' : '') + '</b>'
        if (e.k === 'bad' && e.b === '') return '<b>' + esc(e.a) + '</b>'
        if (e.a === '' || e.a === e.b) return b
        return '<font color="' + muted + '">' + esc(e.a) + '</font>&nbsp;&nbsp;→&nbsp;&nbsp;' + b
    }

    Item {
        id: head
        width: parent.width
        height: Math.max(title.implicitHeight + sub.implicitHeight + 4, navRow.height)

        Text {
            id: title
            text: theme.caseOf(win.isOrig ? win.t('changes_orig_title') : win.t('changes_title'))
            color: theme.headKind === 'hand' ? theme.headInkSelected : theme.ink
            font.family: theme.headKind === 'hand' || theme.headCase === 'upper' ? theme.headFont : theme.uiFont
            font.pointSize: theme.headKind === 'hand' ? theme.headSize : theme.uiSize * 1.12
            font.weight: theme.strongWeight
            font.letterSpacing: theme.headCase === 'upper' ? 1 : 0
        }
        Text {
            id: sub
            anchors.top: title.bottom
            anchors.topMargin: 2
            text: panel.count === 0 ? win.t('changes_none') : win.markAt >= 0 ? win.t('changes_pos', { i: win.markAt + 1, n: panel.count }) : win.t('changes_count', { n: panel.count })
            color: theme.muted
            font.family: theme.uiFont
            font.pointSize: theme.smallSize
        }
        Row {
            id: navRow
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8
            visible: panel.count > 0
            Btn { th: theme; compact: true; label: '↑'; onClicked: win.stepMark(-1) }
            Btn { th: theme; compact: true; label: '↓'; spoken: win.t('hint_next_mark'); onClicked: win.stepMark(1) }
        }
    }

    ListView {
        id: list
        anchors.top: head.bottom
        anchors.topMargin: 12
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.rightMargin: bar.visible ? 14 : 0
        anchors.bottom: parent.bottom
        clip: true
        model: win.entries
        boundsBehavior: Flickable.StopAtBounds
        currentIndex: win.markAt
        spacing: 2
        onCurrentIndexChanged: if (currentIndex >= 0) positionViewAtIndex(currentIndex, ListView.Contain)

        delegate: Rectangle {
            id: entry
            required property var modelData
            required property int index
            readonly property bool on: index === win.markAt
            width: list.width
            height: Math.round(Math.max(theme.base * 2.6, label.implicitHeight + 10))
            radius: Math.min(theme.radius, 8)
            color: on ? theme.rowSel : hover.hovered ? theme.hoverFill : 'transparent'
            Accessible.role: Accessible.ListItem
            Accessible.name: label.text + ', ' + num.text
            Accessible.selectable: true
            Accessible.selected: on
            Accessible.onPressAction: win.goToMark(index)

            Rectangle {
                id: tag
                anchors.left: parent.left
                anchors.leftMargin: 6
                width: 4
                height: parent.height - 12
                anchors.verticalCenter: parent.verticalCenter
                radius: 2
                color: entry.modelData.k === 'bad' ? theme.red : entry.modelData.k === 'fixed' ? theme.green : theme.amber
            }
            Text {
                id: label
                anchors.left: tag.right
                anchors.leftMargin: 10
                anchors.right: num.left
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.StyledText
                elide: Text.ElideRight
                maximumLineCount: 1
                text: panel.line(entry.modelData)
                color: entry.on ? theme.rowSelInk : theme.ink
                font.family: theme.textFont
                font.weight: theme.textWeight
                font.pointSize: theme.uiSize
            }
            Text {
                id: num
                anchors.right: parent.right
                anchors.rightMargin: 8
                anchors.verticalCenter: parent.verticalCenter
                text: win.t('changes_line', { n: entry.modelData.line })
                color: entry.on ? theme.rowSelInk : theme.faint
                opacity: entry.on ? 0.75 : 1
                font.family: theme.uiFont
                font.pointSize: theme.smallSize * 0.95
            }
            HoverHandler { id: hover; cursorShape: Qt.PointingHandCursor }
            TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: win.goToMark(entry.index) }
        }
    }

    Item {
        id: bar
        anchors.top: list.top
        anchors.bottom: list.bottom
        anchors.right: parent.right
        width: 10
        readonly property real limit: Math.max(0, list.contentHeight - list.height)
        visible: limit > 0
        Rectangle {
            anchors.fill: parent
            anchors.leftMargin: 2
            anchors.rightMargin: 2
            radius: theme.radius < 4 ? 0 : 3
            color: theme.track
        }
        Rectangle {
            x: 1
            width: parent.width - 2
            height: list.contentHeight > 0 ? Math.max(30, bar.height * list.height / list.contentHeight) : 30
            y: bar.limit > 0 ? (bar.height - height) * Math.max(0, Math.min(1, list.contentY / bar.limit)) : 0
            radius: theme.radius < 4 ? 0 : 4
            color: barArea.pressed ? theme.accent : barArea.containsMouse ? theme.thumbHot : theme.thumb
            opacity: 0.8
        }
        MouseArea {
            id: barArea
            anchors.fill: parent
            hoverEnabled: true
            preventStealing: true
            function move(y) {
                list.contentY = Math.max(0, Math.min(1, y / bar.height)) * bar.limit
            }
            onPressed: function (m) { move(m.y) }
            onPositionChanged: function (m) { if (pressed) move(m.y) }
        }
    }

    Text {
        anchors.centerIn: list
        width: list.width - 20
        visible: panel.count === 0
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.WordWrap
        text: win.t('changes_empty')
        color: theme.muted
        font.family: theme.uiFont
        font.pointSize: theme.smallSize
    }
}
