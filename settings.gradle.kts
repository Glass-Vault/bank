plugins {
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

rootProject.name = "glass-vault"

include("contracts", "engine", "storage", "simulator", "api")
