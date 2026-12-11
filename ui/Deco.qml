import QtQuick

Canvas {
    property string kind: ''
    onKindChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()
    onPaint: {
        var c = getContext('2d')
        c.clearRect(0, 0, width, height)
        if (kind === 'synth') synth(c)
        else if (kind === 'grid') grid(c)
        else if (kind === 'dots') dots(c)
        else if (kind === 'blobs') glows(c, [[0.08, 0.12, 0.42, '150,236,205'], [0.98, 0.32, 0.45, '255,196,170'], [0.42, 1.05, 0.55, '186,168,255']], 0.55)
    }

    function synth(c) {
        var hz = height * 0.74
        var cx = width * 0.5
        var r = Math.min(width * 0.18, height * 0.26)
        c.globalAlpha = 0.55
        for (var i = 0; i < 40; i++) {
            var sx = (i * 137.5 % 100) / 100 * width
            var sy = (i * 71.3 % 100) / 100 * hz * 0.9
            c.fillStyle = i % 5 === 0 ? 'rgba(94,242,255,0.7)' : 'rgba(255,255,255,0.45)'
            c.fillRect(sx, sy, i % 7 === 0 ? 2 : 1, i % 7 === 0 ? 2 : 1)
        }
        var g = c.createLinearGradient(0, hz - r, 0, hz)
        g.addColorStop(0, 'rgba(255,220,90,0.75)')
        g.addColorStop(1, 'rgba(255,63,210,0.7)')
        c.save()
        c.beginPath()
        c.rect(0, 0, width, hz)
        c.clip()
        c.fillStyle = g
        c.beginPath()
        c.arc(cx, hz, r, 0, Math.PI * 2)
        c.fill()
        c.globalCompositeOperation = 'destination-out'
        for (var k = 0; k < 7; k++) {
            var t = k / 7
            c.fillRect(cx - r, hz - r * 0.55 + t * r * 0.55, 2 * r, 1.5 + k * 1.3)
        }
        c.restore()
        c.globalCompositeOperation = 'source-over'
        c.globalAlpha = 1
        c.strokeStyle = 'rgba(255,63,210,0.32)'
        c.lineWidth = 1
        c.beginPath()
        for (var j = 0; j <= 12; j++) {
            var q = j / 12
            var y = hz + (height - hz) * q * q
            c.moveTo(0, Math.round(y) + 0.5)
            c.lineTo(width, Math.round(y) + 0.5)
        }
        for (var v = -12; v <= 12; v++) {
            c.moveTo(cx + v * width * 0.012, hz)
            c.lineTo(cx + v * width * 0.16, height)
        }
        c.stroke()
        var hl = c.createLinearGradient(0, hz - 30, 0, hz + 30)
        hl.addColorStop(0, 'rgba(255,63,210,0)')
        hl.addColorStop(0.5, 'rgba(255,63,210,0.35)')
        hl.addColorStop(1, 'rgba(255,63,210,0)')
        c.fillStyle = hl
        c.fillRect(0, hz - 30, width, 60)
    }

    function grid(c) {
        var step = 21
        c.strokeStyle = '#d5e2f3'
        c.lineWidth = 1
        c.beginPath()
        for (var x = 0.5; x < width; x += step) {
            c.moveTo(x, 0)
            c.lineTo(x, height)
        }
        for (var y = 0.5; y < height; y += step) {
            c.moveTo(0, y)
            c.lineTo(width, y)
        }
        c.stroke()
        c.strokeStyle = '#ec8f8f'
        c.lineWidth = 1.5
        c.beginPath()
        c.moveTo(width - 14.5, 0)
        c.lineTo(width - 14.5, height)
        c.stroke()
    }

    function dots(c) {
        c.fillStyle = '#b9b8b0'
        for (var y = 8; y < height; y += 16)
            for (var x = 8; x < width; x += 16)
                c.fillRect(x, y, 2, 2)
    }

    function glows(c, list, alpha) {
        for (var i = 0; i < list.length; i++) {
            var b = list[i]
            var r = Math.max(width, height) * b[2]
            var g = c.createRadialGradient(width * b[0], height * b[1], 0, width * b[0], height * b[1], r)
            g.addColorStop(0, 'rgba(' + b[3] + ',' + alpha + ')')
            g.addColorStop(1, 'rgba(' + b[3] + ',0)')
            c.fillStyle = g
            c.fillRect(0, 0, width, height)
        }
    }
}
