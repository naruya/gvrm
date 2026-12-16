import warp as wp


@wp.kernel
def skin(positions: wp.fabricarrayarray(dtype=wp.vec3f), rotations: wp.fabricarrayarray(dtype=wp.quatf),
         rest_positions: wp.array(dtype=wp.vec3f), rest_rotations: wp.array(dtype=wp.quatf),
         joints: wp.array2d(dtype=wp.int32), weights: wp.array2d(dtype=wp.float32),
         reals: wp.array(dtype=wp.quatf), duals: wp.array(dtype=wp.quatf)):
    """dual-quaternion skinning into the prim's Fabric arrays"""
    i = wp.tid()
    first = reals[joints[i, 0]]
    r = wp.quatf(0.0, 0.0, 0.0, 0.0)
    d = wp.quatf(0.0, 0.0, 0.0, 0.0)
    for k in range(4):
        j = joints[i, k]
        w = weights[i, k] * wp.where(wp.dot(reals[j], first) < 0.0, -1.0, 1.0)
        r = r + reals[j] * w
        d = d + duals[j] * w
    n = 1.0 / wp.length(r)
    r = r * n
    t = (d * n) * wp.quat_inverse(r)
    positions[0][i] = wp.quat_rotate(r, rest_positions[i]) + 2.0 * wp.vec3f(t[0], t[1], t[2])
    rotations[0][i] = r * rest_rotations[i]
