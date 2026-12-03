// Plain Java core modules (engine, storage, simulator): no framework, boundaries checked.
plugins {
    id("java-conventions")
    id("module-boundaries")
}

val libs = versionCatalogs.named("libs")

dependencies {
    implementation(project(":contracts"))
    testImplementation(libs.findLibrary("archunit-junit").get())
}
