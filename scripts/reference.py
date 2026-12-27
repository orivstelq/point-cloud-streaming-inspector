"""Regenerate synthetic references with uv run --with lazrs==0.9.0 scripts/reference.py."""
from pathlib import Path
from struct import pack, pack_into, unpack_from
import lazrs


def record(user, number, data):
    return pack('<H16sHH32s', 0, user, number, len(data), b'') + data


def make(fmt):
    # Integer differences at 0.001 give a 3-4-5 horizontal and 5-12-13 spatial triangle.
    vlr = lazrs.LazVlr.new_for_compression(fmt, 0, True)
    points = bytearray()
    for i, (x, y, z) in enumerate([(0, 0, 0), (3000, 4000, 12000)]):
        points += pack('<iiiHBBBBhHd', x, y, z, [4321, 65535][i], 17, 0, [2, 6][i], 0, 0, 1, 123456.0)
        if fmt >= 7:
            points += pack('<HHH', 123 + i, 456 + i, 65432 + i)
        if fmt == 8:
            points += pack('<H', 778)
    wkt = b'LOCAL_CS["Test grid",LOCAL_DATUM["Local",0],UNIT["metre",1]]\0'
    metadata = record(b'laszip encoded', 22204, vlr.record_data()) + record(b'LASF_Projection', 2112, wkt)
    start = 589 + len(metadata)
    compressed = bytearray(lazrs.compress_points(vlr, points, False))
    table = unpack_from('<Q', compressed)[0]
    pack_into('<Q', compressed, 0, start + table)
    evlr = start + len(compressed)
    header = bytearray(375)
    header[:4] = b'LASF'
    pack_into('<H', header, 6, 17)
    pack_into('<BB', header, 24, 1, 4)
    pack_into('<HHHIIBH', header, 90, 1, 2026, 375, start, 3, fmt + 128, vlr.item_size())
    x, y, z = 95000000, -84000000, 72000000
    pack_into('<12d', header, 131, .001, .001, .001, x, y, z, x+3, x, y+4, y, z+12, z)
    pack_into('<QIQQ', header, 235, evlr, 1, 2, 2)
    info = pack('<5dQQdd88x', x+1.5, y+2, z+6, 8, 1, evlr+60, 32, 123456, 123456)
    hierarchy = pack('<H16sHQ32s', 0, b'copc', 1000, 32, b'') + pack('<4iQii', 0, 0, 0, 0, start+8, table-8, 2)
    file = Path(f'browser/fixtures/triangle-{fmt}.copc.laz')
    file.write_bytes(header + record(b'copc', 1, info) + metadata + compressed + hierarchy)
    print(file, start+8, table-8, evlr+60)


for format_id in [6, 7, 8]:
    make(format_id)
