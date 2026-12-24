satellite.js 7.2.0 (https://github.com/shashwatak/satellite-js, MIT licence, LICENSE.txt), the part of it
that turns a published orbit into a position (SGP4). The files are exactly those in the npm package's
dist folder; nothing is changed, and the rest of the package is left out. To check them:

    npm pack satellite.js@7.2.0   (sha1 e2004b48b51ef6caf024f3d21059d8f4d89faf2d)
    diff -r package/dist app/js/vendor/satellite
