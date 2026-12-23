import QtQuick
import QtQuick.Controls

Popup {
    id: chooser
    property int markIndex: -1
    property var alts: []
    property var names: []
    property string nowText: ''
    property string orig: ''
    property string why: ''
    property bool cap: false
    property int capsAll: 0
    property bool capsUp: true
    readonly property int allIndex: alts.length + (cap ? 1 : 0)
    property var back: null
    property int hi: 0
    readonly property bool upper: nowText.length > 0 && nowText.charAt(0) !== nowText.charAt(0).toLowerCase()
    parent: Overlay.overlay
    padding: 6
    modal: false
    focus: true
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    width: Math.max(190, list.implicitWidth + 12)
    readonly property color hiFill: theme.shadow === 'bevel' ? theme.selFill : theme.hoverFill
    readonly property color hiInk: theme.shadow === 'bevel' ? theme.selInk : theme.ink
    background: PanelBg { th: theme }
    enter: Transition {
        NumberAnimation { property: 'opacity'; from: 0; to: 1; duration: 100 }
        NumberAnimation { property: 'scale'; from: 0.96; to: 1; duration: 130; easing.type: Easing.OutCubic }
    }
    onOpened: list.forceActiveFocus()
    onClosed: {
        var to = back
        back = null
        if (to && to !== list) to.forceActiveFocus()
        else keyHandler.forceActiveFocus()
    }

    function withCase(t, up) {
        if (t.length === 0) return t
        return (up ? t.charAt(0).toUpperCase() : t.charAt(0).toLowerCase()) + t.slice(1)
    }

    function pickIndex(i) {
        if (capsAll > 1 && i === allIndex) {
            win.chooseAllCaps(capsUp)
            close()
            return
        }
        if (cap && i === alts.length) {
            win.choose(markIndex, withCase(nowText, !upper))
            close()
            return
        }
        if (i < 0 || i >= alts.length) return
        win.choose(markIndex, cap && upper ? withCase(alts[i], true) : alts[i])
        close()
    }

    contentItem: Column {
        id: list
        spacing: 2
        Keys.onPressed: function (event) {
            if (event.key === Qt.Key_Down) chooser.hi = Math.min(chooser.capsAll > 1 ? chooser.allIndex : chooser.alts.length - (chooser.cap ? 0 : 1), chooser.hi + 1)
            else if (event.key === Qt.Key_Up) chooser.hi = Math.max(0, chooser.hi - 1)
            else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) chooser.pickIndex(chooser.hi)
            else return
            event.accepted = true
        }
        Text {
            visible: chooser.why !== ''
            leftPadding: 10
            rightPadding: 10
            topPadding: 4
            bottomPadding: 6
            text: chooser.why
            color: theme.muted
            font.family: theme.uiFont
            font.pointSize: theme.smallSize
        }
        Repeater {
            model: chooser.alts
            delegate: Rectangle {
                id: opt
                objectName: 'opt:' + index
                required property string modelData
                required property int index
                readonly property bool isNow: modelData === chooser.nowText || (chooser.cap && modelData.toLowerCase() === chooser.nowText.toLowerCase())
                width: Math.max(176, optRow.implicitWidth + 20)
                height: Math.round(theme.base * 2.9)
                radius: Math.min(theme.radius, 7)
                readonly property bool lit: chooser.hi === index || optHover.hovered
                color: lit ? chooser.hiFill : 'transparent'
                Accessible.role: Accessible.MenuItem
                Accessible.name: optText.text
                Accessible.checkable: true
                Accessible.checked: isNow
                Accessible.onPressAction: chooser.pickIndex(index)
                Row {
                    id: optRow
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 10
                    spacing: 8
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        width: theme.base * 1.2
                        text: opt.isNow ? '✓' : ''
                        color: theme.accent
                        font.pointSize: theme.base * 1.1
                        font.weight: Font.Bold
                    }
                    Text {
                        id: optText
                        anchors.verticalCenter: parent.verticalCenter
                        text: chooser.names.length > opt.index ? chooser.names[opt.index] : opt.modelData
                        color: opt.lit ? chooser.hiInk : theme.ink
                        font.family: theme.textFont
                        font.pointSize: theme.textSize * 0.92
                        font.weight: opt.isNow ? theme.strongWeight : theme.textWeight
                    }
                    Text {
                        anchors.verticalCenter: parent.verticalCenter
                        visible: opt.modelData === chooser.orig && !opt.isNow
                        text: win.t('chooser_as_was')
                        color: opt.lit ? chooser.hiInk : theme.muted
                        font.family: theme.uiFont
                        font.pointSize: theme.smallSize
                    }
                }
                HoverHandler { id: optHover; cursorShape: Qt.PointingHandCursor; onHoveredChanged: if (hovered) chooser.hi = opt.index }
                TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: chooser.pickIndex(opt.index) }
            }
        }
        Rectangle {
            visible: chooser.cap
            width: list.width - 8
            x: 4
            height: 1
            color: theme.line
        }
        Rectangle {
            id: capOpt
            objectName: 'opt:cap'
            visible: chooser.cap
            width: Math.max(176, capRow.implicitWidth + 20)
            height: Math.round(theme.base * 2.9)
            radius: Math.min(theme.radius, 7)
            color: chooser.hi === chooser.alts.length || capHover.hovered ? chooser.hiFill : 'transparent'
            Accessible.role: Accessible.MenuItem
            Accessible.name: win.t('chooser_capital')
            Accessible.checkable: true
            Accessible.checked: chooser.upper
            Accessible.onPressAction: chooser.pickIndex(chooser.alts.length)
            Row {
                id: capRow
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 10
                spacing: 8
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: theme.base * 1.2
                    text: chooser.upper ? '✓' : ''
                    color: theme.accent
                    font.pointSize: theme.base * 1.1
                    font.weight: Font.Bold
                }
                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: win.t('chooser_capital')
                    color: theme.ink
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
            }
            HoverHandler { id: capHover; cursorShape: Qt.PointingHandCursor; onHoveredChanged: if (hovered) chooser.hi = chooser.alts.length }
            TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: chooser.pickIndex(chooser.alts.length) }
        }
        Rectangle {
            visible: chooser.capsAll > 1
            width: list.width - 8
            x: 4
            height: 1
            color: theme.line
        }
        Rectangle {
            id: allOpt
            objectName: 'opt:all'
            visible: chooser.capsAll > 1
            width: Math.max(176, allText.implicitWidth + 20)
            height: Math.round(theme.base * 2.9)
            radius: Math.min(theme.radius, 7)
            color: chooser.hi === chooser.allIndex || allHover.hovered ? chooser.hiFill : 'transparent'
            Accessible.role: Accessible.MenuItem
            Accessible.name: allText.text
            Accessible.onPressAction: chooser.pickIndex(chooser.allIndex)
            Text {
                id: allText
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: 10
                text: win.t(chooser.capsUp ? 'chooser_caps_up' : 'chooser_caps_down', { n: chooser.capsAll })
                color: theme.ink
                font.family: theme.uiFont
                font.pointSize: theme.uiSize
            }
            HoverHandler { id: allHover; cursorShape: Qt.PointingHandCursor; onHoveredChanged: if (hovered) chooser.hi = chooser.allIndex }
            TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: chooser.pickIndex(chooser.allIndex) }
        }
    }
}
