import { rmSync } from 'node:fs'

/** Remove the build output so stale modules cannot leak into a package. */
rmSync('dist', { recursive: true, force: true })
