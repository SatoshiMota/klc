import QtQuick
import QtQuick.Controls

Item {
    id: gallery
    property int hi: Math.max(0, theme.keys.indexOf(theme.mode))
    property int over: -1
    property bool keyed: false
    property bool gone: false
    property bool uiOpen: false
    property bool langOpen: win.lang === ''
    readonly property int cols: 2
    readonly property real gap: 10
    readonly property real tileW: Math.floor((width - (cols - 1) * gap) / cols)
    readonly property real artH: Math.round(tileW * 0.56)
    readonly property real nameH: 22
    readonly property real tileH: artH + nameH + 4

    component Chip: Rectangle {
        id: chip
        property string text: ''
        property bool on: false
        signal tap()
        width: Math.max(44, chipText.implicitWidth + 20)
        height: 28
        radius: Math.min(theme.btnRadius, 8)
        color: on ? theme.selFill : chipHover.hovered ? theme.hoverFill : 'transparent'
        border.width: on ? 0 : 1
        border.color: theme.line
        Accessible.role: Accessible.RadioButton
        Accessible.name: text
        Accessible.checkable: true
        Accessible.checked: on
        Accessible.onPressAction: tap()
        Text {
            id: chipText
            anchors.centerIn: parent
            text: chip.text
            color: chip.on ? theme.selInk : theme.ink
            font.family: theme.uiFont
            font.pointSize: theme.uiSize
            font.weight: chip.on ? theme.strongWeight : theme.uiWeight
        }
        HoverHandler { id: chipHover; cursorShape: Qt.PointingHandCursor }
        TapHandler { onTapped: chip.tap() }
    }

    HoverHandler {
        id: pointer
        property real movedAt: 0
        property point last: Qt.point(-1, -1)
        onHoveredChanged: {
            if (hovered) return
            movedAt = Date.now()
            if (gallery.over >= 0) {
                gallery.gone = true
                back.restart()
            }
        }
        onPointChanged: {
            var p = point.scenePosition
            if (Math.abs(p.x - last.x) + Math.abs(p.y - last.y) < 0.5) return
            last = p
            movedAt = Date.now()
            if (gallery.gone) back.restart()
            else if (gallery.over >= 0 && theme.preview !== theme.keys[gallery.over]) show.restart()
        }
    }

    component Picker: Rectangle {
        id: picker
        property var items: []
        property string current: ''
        signal picked(string code)
        readonly property int rowH: 30
        width: parent.width
        height: Math.min(items.length, 7) * rowH + 2
        radius: Math.min(theme.radius, 8)
        color: 'transparent'
        border.width: 1
        border.color: theme.line
        clip: true
        ListView {
            id: plist
            anchors.fill: parent
            anchors.margins: 1
            model: picker.items
            boundsBehavior: Flickable.StopAtBounds
            Component.onCompleted: {
                for (var i = 0; i < picker.items.length; i++) if (picker.items[i].code === picker.current) positionViewAtIndex(i, ListView.Center)
            }
            delegate: Rectangle {
                id: prow
                required property var modelData
                required property int index
                readonly property bool on: modelData.code === picker.current
                width: plist.width
                height: picker.rowH
                color: on ? theme.selFill : prowHover.hovered ? theme.hoverFill : 'transparent'
                Accessible.role: Accessible.ListItem
                Accessible.name: modelData.name
                Accessible.selectable: true
                Accessible.selected: on
                Accessible.onPressAction: picker.picked(modelData.code)
                Text {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.leftMargin: 10
                    anchors.rightMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    elide: Text.ElideRight
                    text: prow.modelData.name
                    color: prow.on ? theme.selInk : theme.ink
                    font.family: theme.uiFont
                    font.pointSize: Math.min(theme.uiSize, 11)
                    font.weight: prow.on ? theme.strongWeight : theme.uiWeight
                }
                HoverHandler { id: prowHover; cursorShape: Qt.PointingHandCursor }
                TapHandler { onTapped: picker.picked(prow.modelData.code) }
            }
        }
        MouseArea {
            anchors.fill: parent
            acceptedButtons: Qt.NoButton
            onWheel: function (w) {
                var dy = w.pixelDelta.y !== 0 ? w.pixelDelta.y : w.angleDelta.y / 120 * picker.rowH * 2
                plist.contentY = Math.max(plist.originY, Math.min(plist.originY + plist.contentHeight - plist.height, plist.contentY - dy))
                w.accepted = true
            }
        }
    }

    Component.onCompleted: flick.forceActiveFocus()
    Component.onDestruction: theme.preview = ''

    function pick(i) {
        hi = i
        theme.preview = ''
        theme.setMode(theme.keys[i])
        win.saveUi()
    }

    function move(d) {
        keyed = true
        hi = (hi + d + theme.keys.length) % theme.keys.length
        theme.preview = theme.keys[hi]
    }

    function reveal(item) {
        var y = item.mapToItem(flick.contentItem, 0, 0).y
        if (y < flick.contentY) flick.contentY = Math.max(0, y - 6)
        else if (y + item.height > flick.contentY + flick.height) flick.contentY = Math.min(flick.contentHeight - flick.height, y + item.height - flick.height + 6)
    }

    function enter(i) {
        gone = false
        back.stop()
        keyed = false
        over = i
        hi = i
        show.restart()
    }

    Timer {
        id: show
        interval: theme.preview !== '' ? 25 : 60
        onTriggered: {
            if (scrolling.running) restart()
            else if (gallery.over >= 0 && Date.now() - pointer.movedAt < 250) theme.preview = theme.keys[gallery.over]
        }
    }

    Timer {
        id: scrolling
        interval: 120
    }

    function leave(i) {
        if (over !== i) return
        gone = true
        back.restart()
    }

    Timer {
        id: back
        interval: 160
        onTriggered: {
            if (scrolling.running) {
                restart()
                return
            }
            if (Date.now() - pointer.movedAt > 300) return
            show.stop()
            gallery.gone = false
            gallery.over = -1
            gallery.keyed = false
            theme.preview = ''
            gallery.hi = Math.max(0, theme.keys.indexOf(theme.mode))
        }
    }

    Item {
        id: head
        width: parent.width
        height: 34
        Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            text: theme.caseOf(win.t('settings_title'))
            color: theme.headKind === 'hand' ? theme.headInkSelected : theme.ink
            font.family: theme.headKind === 'hand' || theme.headCase === 'upper' ? theme.headFont : theme.uiFont
            font.pointSize: theme.uiSize * 1.12
            font.weight: theme.strongWeight
            font.letterSpacing: theme.headCase === 'upper' ? 1 : 0
        }
        Btn {
            th: theme
            compact: true
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            objectName: 'done'
            label: win.t('settings_done')
            onClicked: win.closeGallery(true)
        }
    }

    Item {
        id: zoomRow
        y: head.height + 10
        width: parent.width
        height: 32

        Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            text: win.t('settings_scale')
            color: theme.muted
            font.family: theme.uiFont
            font.pointSize: theme.uiSize
        }

        Row {
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            spacing: 6

            Repeater {
                model: [['−', -0.05], ['', 0], ['+', 0.05]]
                delegate: Rectangle {
                    id: zb
                    required property var modelData
                    readonly property bool value: modelData[0] === ''
                    readonly property bool can: value ? win.zoom !== 1 : modelData[1] < 0 ? win.zoom > 0.801 : win.zoom < 1.249
                    width: value ? 58 : 32
                    height: 28
                    radius: Math.min(theme.btnRadius, 8)
                    color: zhover.hovered && can ? theme.hoverFill : 'transparent'
                    border.width: value ? 0 : 1
                    border.color: theme.line
                    opacity: can || value ? 1 : 0.4
                    Text {
                        anchors.centerIn: parent
                        text: zb.value ? Math.round(win.zoom * 100) + '%' : zb.modelData[0]
                        color: theme.ink
                        font.family: theme.uiFont
                        font.pointSize: theme.uiSize * (zb.value ? 1 : 1.15)
                        font.weight: zb.value ? theme.strongWeight : theme.uiWeight
                    }
                    HoverHandler { id: zhover; cursorShape: zb.can ? Qt.PointingHandCursor : Qt.ArrowCursor }
                    TapHandler {
                        onTapped: {
                            if (!zb.can) return
                            win.setZoom(zb.value ? 1 : win.zoom + zb.modelData[1])
                        }
                    }
                }
            }
        }
    }

    Flickable {
        id: flick
        objectName: 'gallery'
        y: zoomRow.y + zoomRow.height + 8
        width: parent.width
        height: hint.y - y - 10
        contentHeight: sections.y + sections.height
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        focus: true
        onContentYChanged: scrolling.restart()
        Keys.onPressed: function (e) {
            if (e.key === Qt.Key_Right) gallery.move(1)
            else if (e.key === Qt.Key_Left) gallery.move(-1)
            else if (e.key === Qt.Key_Down) gallery.move(gallery.cols)
            else if (e.key === Qt.Key_Up) gallery.move(-gallery.cols)
            else if (e.key === Qt.Key_Return || e.key === Qt.Key_Enter || e.key === Qt.Key_Space) gallery.pick(gallery.hi)
            else return
            e.accepted = true
        }

        Column {
            id: topCol
            width: flick.width
            spacing: 6

            Item {
                width: parent.width
                height: Math.max(32, updText.implicitHeight + 8)
                visible: win.update !== null
                Text {
                    id: updText
                    anchors.left: parent.left
                    anchors.right: updChip.visible ? updChip.left : parent.right
                    anchors.rightMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    wrapMode: Text.WordWrap
                    text: win.updateText()
                    color: win.update && win.update.status === 'failed' ? theme.red : theme.ink
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
                Chip {
                    id: updChip
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    visible: win.update !== null && (win.update.status === '' || win.update.status === 'failed')
                    on: true
                    text: win.t('update_install')
                    onTap: win.installUpdate()
                }
            }

            Item {
                width: parent.width
                height: Math.max(32, checkText.implicitHeight + 8)
                visible: win.canUpdate && win.update === null
                Text {
                    id: checkText
                    anchors.left: parent.left
                    anchors.right: checkChip.left
                    anchors.rightMargin: 10
                    anchors.verticalCenter: parent.verticalCenter
                    wrapMode: Text.WordWrap
                    text: win.updCheck === 'checking' ? win.t('update_checking') : win.updCheck === 'latest' ? win.t('update_latest', { current: win.appVersion }) : win.updCheck === 'failed' ? win.t('update_check_failed') : win.t('update_version', { current: win.appVersion })
                    color: win.updCheck === 'failed' ? theme.red : theme.muted
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
                Chip {
                    id: checkChip
                    objectName: 'update-check'
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: win.t('update_check')
                    onTap: win.checkUpdates()
                }
            }

            Item {
                width: parent.width
                height: Math.max(32, pairLabel.implicitHeight + 8)
                Text {
                    id: pairLabel
                    anchors.left: parent.left
                    anchors.right: pairChip.left
                    anchors.rightMargin: 8
                    anchors.verticalCenter: parent.verticalCenter
                    wrapMode: Text.WordWrap
                    text: win.t('settings_languages') + ': English +'
                    color: theme.muted
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
                Chip {
                    id: pairChip
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: (win.langPending !== null ? (win.langPending === '' ? win.t('settings_system', { name: win.packName(win.langSystem) }) : win.packName(win.langPending)) : win.lang === '' ? win.t('packs_pick') : win.packName(win.lang)) + (gallery.langOpen ? '  ▴' : '  ▾')
                    on: win.lang === '' && !gallery.langOpen
                    onTap: gallery.langOpen = !gallery.langOpen
                }
            }

            Picker {
                visible: gallery.langOpen
                items: (win.langSystem !== '' ? [{ code: '', name: win.t('settings_system', { name: win.packName(win.langSystem) }) }] : []).concat(win.packs.map(function (p) { return { code: p.id, name: p.name } }))
                current: win.langPending !== null ? win.langPending : win.langChosen
                onPicked: function (code) { win.switchLangs(code) }
            }

            Item {
                width: parent.width
                height: 32
                Text {
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    text: win.t('settings_interface')
                    color: theme.muted
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
                Chip {
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    text: (win.uiPending !== null ? (win.uiPending === '' ? win.t('settings_system', { name: win.uiName(win.uiSystem) }) : win.uiName(win.uiPending)) : win.uiChosen === '' ? win.t('settings_system', { name: win.uiName(win.uiLang) }) : win.uiName(win.uiLang)) + (gallery.uiOpen ? '  ▴' : '  ▾')
                    onTap: gallery.uiOpen = !gallery.uiOpen
                }
            }

            Picker {
                visible: gallery.uiOpen
                items: [{ code: '', name: win.t('settings_system', { name: win.uiName(win.uiSystem) }) }].concat(win.uiLangs)
                current: win.uiPending !== null ? win.uiPending : win.uiChosen
                onPicked: function (code) { win.setUiLang(code) }
            }

            Item {
                width: parent.width
                height: 28
                Text {
                    anchors.left: parent.left
                    anchors.bottom: parent.bottom
                    anchors.bottomMargin: 4
                    text: win.t('settings_style')
                    color: theme.muted
                    font.family: theme.uiFont
                    font.pointSize: theme.uiSize
                }
            }

            Rectangle {
                width: parent.width
                height: 1
                color: theme.line
            }
        }

        Column {
            id: sections
            y: topCol.height + 14
            width: flick.width
            spacing: 14

            Repeater {
                model: theme.groups
                delegate: Column {
                    id: section
                    required property var modelData
                    width: sections.width
                    spacing: 8

                    Text {
                        width: parent.width
                        height: 18
                        verticalAlignment: Text.AlignVCenter
                        elide: Text.ElideRight
                        text: win.t(section.modelData[0])
                        color: theme.muted
                        font.family: theme.uiFont
                        font.pointSize: Math.min(theme.smallSize, 10)
                        font.weight: theme.strongWeight
                    }

                    Grid {
                        columns: gallery.cols
                        spacing: gallery.gap

                        Repeater {
                            model: theme.keys.slice(section.modelData[1], section.modelData[2])
                            delegate: Item {
                                id: tile
                                objectName: 'theme:' + modelData
                                required property string modelData
                                readonly property var s: win.styleOf(modelData)
                                readonly property int index: theme.keys.indexOf(modelData)
                                readonly property bool active: gallery.hi === index
                                onActiveChanged: if (active && gallery.keyed) gallery.reveal(tile)
                                readonly property bool chosen: theme.mode === modelData
                                width: gallery.tileW
                                height: gallery.tileH
                                Accessible.role: Accessible.RadioButton
                                Accessible.name: win.themeName(modelData)
                                Accessible.checkable: true
                                Accessible.checked: chosen
                                Accessible.onPressAction: gallery.pick(index)

                                Rectangle {
                                    id: frameRect
                                    width: parent.width
                                    height: gallery.artH
                                    radius: 12
                                    color: 'transparent'
                                    border.width: tile.active ? 3 : tile.chosen ? 2 : 1
                                    border.color: tile.active || tile.chosen ? theme.accent : theme.line
                                    z: 1
                                    Rectangle {
                                        visible: tile.chosen
                                        anchors.right: parent.right
                                        anchors.top: parent.top
                                        anchors.margins: -5
                                        width: 20
                                        height: 20
                                        radius: 10
                                        color: theme.accent
                                        Text {
                                            anchors.centerIn: parent
                                            text: '✓'
                                            color: theme.accentInk
                                            font.pointSize: 9
                                            font.bold: true
                                        }
                                    }
                                }

                                Rectangle {
                                    id: art
                                    x: 4
                                    y: 4
                                    width: parent.width - 8
                                    height: gallery.artH - 8
                                    radius: 9
                                    clip: true
                                    color: tile.s.bg
                                    Rectangle {
                                        anchors.fill: parent
                                        visible: tile.s.bg2 !== ''
                                        gradient: Gradient {
                                            GradientStop { position: 0; color: tile.s.bg }
                                            GradientStop { position: 1; color: tile.s.bg2 !== '' ? tile.s.bg2 : tile.s.bg }
                                        }
                                    }
                                    Rectangle {
                                        visible: tile.s.panel !== ''
                                        anchors.fill: parent
                                        anchors.margins: 4
                                        color: tile.s.panel !== '' ? tile.s.panel : 'transparent'
                                        Bevel {}
                                    }
                                    Rectangle {
                                        visible: tile.s.shadow === 'hard'
                                        x: mini.x + 3
                                        y: mini.y + 3
                                        width: mini.width
                                        height: mini.height
                                        color: tile.s.shadowColor
                                    }
                                    Rectangle {
                                        id: mini
                                        x: 9
                                        y: 9
                                        width: parent.width - 18
                                        height: parent.height - 18
                                        radius: Math.min(tile.s.radius, 10)
                                        color: tile.s.field
                                        border.width: tile.s.shadow === 'bevel' ? 0 : Math.min(2, Math.max(1, tile.s.cardBorder))
                                        border.color: tile.s.btn === 'hard' ? tile.s.shadowColor : tile.s.line
                                        Bevel { visible: tile.s.shadow === 'bevel'; sunken: true; deep: false }
                                        Row {
                                            x: 8
                                            anchors.verticalCenter: parent.verticalCenter
                                            anchors.verticalCenterOffset: -6
                                            Text {
                                                text: win.t('tile_text_a')
                                                color: tile.s.ink
                                                font.family: theme.fam(tile.s.textFont)
                                                font.pointSize: 9.8
                                                font.weight: tile.s.textWeight
                                            }
                                            Item {
                                                width: word.implicitWidth
                                                height: word.implicitHeight
                                                Rectangle {
                                                    anchors.fill: parent
                                                    anchors.leftMargin: -2
                                                    anchors.rightMargin: -2
                                                    anchors.topMargin: tile.s.mark === 'marker' ? 3 : 1
                                                    radius: tile.s.mark === 'pill' || tile.s.mark === 'outline' ? 4 : tile.s.mark === 'pen' ? height / 2 : 0
                                                    color: tile.s.mark === 'pen' ? 'transparent' : tile.s.greenFill
                                                    border.width: tile.s.mark === 'outline' || tile.s.mark === 'pen' ? 1.3 : 0
                                                    border.color: tile.s.green
                                                }
                                                Rectangle {
                                                    visible: tile.s.mark === 'pill' || tile.s.mark === 'underline'
                                                    anchors.left: parent.left
                                                    anchors.right: parent.right
                                                    anchors.bottom: parent.bottom
                                                    height: 2
                                                    color: tile.s.green
                                                }
                                                Text {
                                                    id: word
                                                    text: win.t('tile_text_b')
                                                    color: tile.s.ink
                                                    font.family: theme.fam(tile.s.textFont)
                                                    font.pointSize: 9.8
                                                    font.weight: tile.s.textWeight
                                                }
                                            }
                                        }
                                        Rectangle {
                                            visible: tile.s.btn === 'hard'
                                            x: chip.x + 2
                                            y: chip.y + 2
                                            width: chip.width
                                            height: chip.height
                                            color: tile.s.shadowColor
                                        }
                                        Rectangle {
                                            id: chip
                                            anchors.right: parent.right
                                            anchors.bottom: parent.bottom
                                            anchors.rightMargin: 7
                                            anchors.bottomMargin: 6
                                            width: Math.round(parent.width * 0.34)
                                            height: 12
                                            radius: tile.s.btn === 'pill' ? 6 : Math.min(tile.s.btnRadius, 4)
                                            rotation: tile.s.btn === 'ink' ? -2 : 0
                                            color: tile.s.btn === 'bevel' ? tile.s.surface : (tile.s.primary !== '' ? tile.s.primary : tile.s.accent)
                                            border.width: tile.s.btn === 'hard' ? 2 : 0
                                            border.color: tile.s.shadowColor
                                            Rectangle {
                                                anchors.fill: parent
                                                radius: parent.radius
                                                visible: tile.s.accent2 !== '' && tile.s.btn !== 'bevel'
                                                gradient: Gradient {
                                                    orientation: Gradient.Horizontal
                                                    GradientStop { position: 0; color: tile.s.primary !== '' ? tile.s.primary : tile.s.accent }
                                                    GradientStop { position: 1; color: tile.s.primary2 !== '' ? tile.s.primary2 : (tile.s.accent2 !== '' ? tile.s.accent2 : tile.s.accent) }
                                                }
                                            }
                                            Bevel { visible: tile.s.btn === 'bevel'; deep: false }
                                        }
                                    }
                                }

                                Text {
                                    y: gallery.artH + 4
                                    x: 4
                                    width: parent.width - 8
                                    height: gallery.nameH
                                    verticalAlignment: Text.AlignVCenter
                                    elide: Text.ElideRight
                                    text: win.themeName(tile.modelData)
                                    color: tile.active || tile.chosen ? theme.ink : theme.muted
                                    font.family: theme.uiFont
                                    font.pointSize: Math.min(theme.uiSize, 10)
                                    font.weight: tile.chosen ? theme.strongWeight : theme.uiWeight
                                }

                                HoverHandler {
                                    cursorShape: Qt.PointingHandCursor
                                    onHoveredChanged: hovered ? gallery.enter(tile.index) : gallery.leave(tile.index)
                                }
                                TapHandler { onTapped: gallery.pick(tile.index) }
                            }
                        }
                    }
                }
            }
        }
    }

    Text {
        id: hint
        y: parent.height - height
        width: parent.width
        height: 52
        verticalAlignment: Text.AlignBottom
        wrapMode: Text.WordWrap
        maximumLineCount: 3
        elide: Text.ElideRight
        text: win.t('settings_hint', { keys: win.mac ? '⌘+, ⌘−, ⌘0' : 'Ctrl++, Ctrl+−, Ctrl+0' })
        color: theme.muted
        font.family: theme.uiFont
        font.pointSize: Math.min(theme.smallSize, 10)
    }
}
