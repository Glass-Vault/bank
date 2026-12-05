plugins {
    id("java-conventions")
    id("module-boundaries")
    `java-library`
}

// contracts has no dependencies: it holds the shared interfaces and types only.
dependencies {
    testImplementation(libs.archunit.junit)
}
